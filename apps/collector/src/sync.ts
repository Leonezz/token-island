/**
 * Cloud sync: pushes daily rollups (`CloudDay[]`) to the Token Island cloud.
 *
 * - Enabled only when config `cloud.enabled && url && apiKey`.
 * - The `cloud` section of `config.json` is re-read on every tick and manual
 *   sync, so `tokenisland register` takes effect without restarting the daemon.
 * - Auto-sync every `intervalMinutes` when new events arrived, plus a 60 s
 *   debounce after the first new event.
 * - Failures are stored (truncated) and never break collection.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CloudDay, CloudSyncStatus } from '@token-island/core';
import { readCloudSettings, type CollectorCloudConfig, type DeviceIdentity } from './config.js';
import { VERSION } from './version.js';

const MAX_ERROR_LENGTH = 300;
const DEBOUNCE_MS = 60_000;
const STARTUP_RETRY_MS = 5_000;
const MAX_BACKOFF_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const SYNCED_DAYS_KV_KEY = 'cloud.syncedDays';

interface SyncedDaysCache {
  target: string;
  days: Record<string, string>;
}

function sortedModelsTuple(models: Record<string, number> | undefined): Array<[string, number]> | null {
  if (!models) return null;
  const entries = Object.entries(models)
    .filter(([, tokens]) => Number.isFinite(tokens) && tokens > 0)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries.length > 0 ? entries : null;
}

function dayFingerprint(day: CloudDay): string {
  const models = sortedModelsTuple(day.models);
  const projects = day.projects
    ? Object.entries(day.projects)
        .filter(([, entry]) => entry && entry.totalTokens > 0)
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .map(([name, entry]) => [
          name,
          entry.totalTokens,
          Math.round(entry.costUsd * 1e6) / 1e6,
          entry.messages,
          sortedModelsTuple(entry.models),
        ])
    : undefined;
  return JSON.stringify([
    day.inputTokens,
    day.outputTokens,
    day.cacheReadTokens,
    day.cacheWriteTokens,
    day.reasoningTokens,
    day.totalTokens,
    day.unpricedTokens,
    Math.round(day.costUsd * 1e6) / 1e6,
    day.messages,
    models,
    projects && projects.length > 0 ? projects : null,
  ]);
}

function parseSyncedDaysCache(raw: string | null): SyncedDaysCache | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.target !== 'string' || !rec.days || typeof rec.days !== 'object' || Array.isArray(rec.days)) {
      return null;
    }
    const days: Record<string, string> = {};
    for (const [date, fp] of Object.entries(rec.days as Record<string, unknown>)) {
      if (typeof fp === 'string') days[date] = fp;
    }
    return { target: rec.target, days };
  } catch {
    return null;
  }
}

export interface SyncKeyValueStore {
  getKv(key: string): string | null;
  setKv(key: string, value: string): void;
}

export interface CloudSyncOptions {
  configPath: string;
  /** Boot-time cloud config; runtime ticks re-read the file. */
  cloud: CollectorCloudConfig;
  store: SyncKeyValueStore;
  getDays: () => CloudDay[];
  timezone: () => string;
  version?: string;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export interface SyncResult {
  ok: boolean;
  lastSyncAt: number | null;
  error: string | null;
  disabled: boolean;
}

interface IngestResponse {
  ok?: unknown;
  username?: unknown;
}

function truncate(message: string): string {
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message;
}

export function formatSyncError(caught: unknown): string {
  if (!(caught instanceof Error)) return truncate(String(caught));
  const base = caught.message || caught.name || 'sync failed';
  const cause = (caught as Error & { cause?: unknown }).cause;
  if (!cause) return truncate(base);
  if (cause instanceof Error) {
    const code = typeof (cause as Error & { code?: unknown }).code === 'string'
      ? ((cause as Error & { code?: string }).code ?? '')
      : '';
    const detail = cause.message || cause.name || '';
    if (code && detail && !detail.includes(code)) {
      return truncate(`${base} (${code}: ${detail})`);
    }
    if (detail && detail !== base) {
      return truncate(`${base} (${detail})`);
    }
    if (code) {
      return truncate(`${base} (${code})`);
    }
    return truncate(base);
  }
  const causeText = String(cause).trim();
  return causeText && causeText !== base ? truncate(`${base} (${causeText})`) : truncate(base);
}

export class CloudSync {
  private cloud: CollectorCloudConfig;
  private lastSyncAtValue: number | null = null;
  private lastErrorValue: string | null = null;
  private dirty = false;
  private syncing = false;
  private intervalTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private intervalMs = 0;
  private consecutiveFailures = 0;
  private nextRetryAt = 0;

  constructor(private readonly options: CloudSyncOptions) {
    this.cloud = options.cloud;
    const storedSyncAt = Number.parseInt(options.store.getKv('cloud.lastSyncAt') ?? '', 10);
    this.lastSyncAtValue = Number.isFinite(storedSyncAt) && storedSyncAt > 0 ? storedSyncAt : null;
    this.lastErrorValue = options.store.getKv('cloud.lastError') || null;
    // Recover automatically on boot if the previous run had never synced or left an unresolved error.
    this.dirty = this.lastErrorValue !== null || this.lastSyncAtValue === null;
  }

  /** Re-reads the cloud section from disk; keeps the previous config on read errors. */
  reload(): void {
    const { cloud, error } = readCloudSettings(this.options.configPath);
    if (error) return;
    this.cloud = cloud;
  }

  isEnabled(): boolean {
    return this.cloud.enabled && this.cloud.url.length > 0 && this.cloud.apiKey.length > 0;
  }

  status(): CloudSyncStatus {
    this.reload();
    const username = this.cloud.username || this.options.store.getKv('cloud.username') || null;
    return {
      enabled: this.isEnabled(),
      lastSyncAt: this.lastSyncAtValue,
      lastError: this.lastErrorValue,
      username,
      endpoint: this.cloud.url.length > 0 ? this.cloud.url : null,
    };
  }

  /** Marks new events so the auto-sync interval / debounce actually pushes them. */
  onNewEvents(): void {
    this.dirty = true;
    this.reload();
    if (!this.isEnabled() || !this.cloud.autoSync) return;
    if (this.debounceTimer) return;
    const now = this.options.now ?? Date.now;
    const delayMs = Math.max(DEBOUNCE_MS, this.nextRetryAt - now());
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.performSync(false);
    }, delayMs);
    this.debounceTimer.unref?.();
  }

  start(): void {
    this.reload();
    this.armInterval();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    if (this.dirty && this.isEnabled() && this.cloud.autoSync) {
      const now = this.options.now ?? Date.now;
      const delayMs = Math.max(STARTUP_RETRY_MS, this.nextRetryAt - now());
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        void this.performSync(false);
      }, delayMs);
      this.debounceTimer.unref?.();
    }
  }

  stop(): void {
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.intervalTimer = null;
    this.debounceTimer = null;
  }

  private armInterval(): void {
    const nextIntervalMs = Math.max(1, this.cloud.intervalMinutes) * 60_000;
    if (this.intervalTimer && this.intervalMs === nextIntervalMs) return;
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.intervalMs = nextIntervalMs;
    this.intervalTimer = setInterval(() => {
      void this.tick();
    }, nextIntervalMs);
    this.intervalTimer.unref?.();
  }

  private async tick(): Promise<void> {
    this.reload();
    if (!this.isEnabled() || !this.cloud.autoSync) return;
    if (this.intervalMs !== Math.max(1, this.cloud.intervalMinutes) * 60_000) this.armInterval();
    if (!this.dirty) return;
    const now = this.options.now ?? Date.now;
    if (now() < this.nextRetryAt) return;
    await this.performSync(false);
  }

  /** Manual or forced sync (also used by `POST /api/cloud/sync`). */
  async syncNow(): Promise<SyncResult> {
    this.reload();
    if (!this.isEnabled()) {
      return {
        ok: false,
        lastSyncAt: this.lastSyncAtValue,
        error: 'cloud sync disabled (cloud.enabled/url/apiKey missing in config.json)',
        disabled: true,
      };
    }
    return this.performSync(true);
  }

  private async performSync(manual: boolean): Promise<SyncResult> {
    if (this.syncing) {
      return { ok: false, lastSyncAt: this.lastSyncAtValue, error: 'sync already in progress', disabled: false };
    }
    this.syncing = true;
    const now = this.options.now ?? Date.now;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    try {
      const allDays = this.options.getDays();
      if (allDays.length === 0) {
        this.dirty = false;
        return { ok: true, lastSyncAt: this.lastSyncAtValue, error: null, disabled: false };
      }
      const device = this.resolveDeviceIdentity();
      const endpoint = `${this.cloud.url.replace(/\/+$/, '')}/api/v1/ingest`;
      const targetKey = `${endpoint}|${this.cloud.username}|${device.deviceId}`;
      const cached = parseSyncedDaysCache(this.options.store.getKv(SYNCED_DAYS_KV_KEY));
      const storedDays = cached && cached.target === targetKey ? cached.days : {};
      const fingerprints = new Map<string, string>();
      for (const day of allDays) {
        fingerprints.set(day.date, dayFingerprint(day));
      }

      const daysToSend =
        !manual && cached && cached.target === targetKey
          ? allDays.filter((day) => fingerprints.get(day.date) !== storedDays[day.date])
          : allDays;

      if (!manual && daysToSend.length === 0) {
        this.dirty = false;
        return { ok: true, lastSyncAt: this.lastSyncAtValue, error: null, disabled: false };
      }

      const body = {
        version: this.options.version ?? VERSION,
        client: 'collector',
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        platform: device.platform,
        days: daysToSend,
        meta: {
          timezone: this.options.timezone(),
          rangeStart: daysToSend[0]?.date ?? '',
          ...(manual ? { manual: true } : {}),
        },
      };
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.cloud.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        let detail = '';
        try {
          detail = (await response.text()).slice(0, 160);
        } catch {
          // Ignore unreadable error bodies.
        }
        throw new Error(`cloud responded ${response.status}${detail ? `: ${detail}` : ''}`);
      }
      let parsed: IngestResponse = {};
      try {
        parsed = (await response.json()) as IngestResponse;
      } catch {
        parsed = {};
      }
      this.lastSyncAtValue = now();
      this.lastErrorValue = null;
      this.dirty = false;
      this.consecutiveFailures = 0;
      this.nextRetryAt = 0;
      this.options.store.setKv('cloud.lastSyncAt', String(this.lastSyncAtValue));
      this.options.store.setKv('cloud.lastError', '');

      const nextSyncedDays: Record<string, string> = {};
      for (const day of allDays) {
        const prevFp = storedDays[day.date];
        if (prevFp !== undefined) nextSyncedDays[day.date] = prevFp;
      }
      for (const day of daysToSend) {
        const fp = fingerprints.get(day.date);
        if (fp !== undefined) nextSyncedDays[day.date] = fp;
      }

      const username =
        typeof parsed.username === 'string' && parsed.username.length > 0
          ? parsed.username
          : this.cloud.username;
      const finalTargetKey = `${endpoint}|${username}|${device.deviceId}`;
      this.options.store.setKv(
        SYNCED_DAYS_KV_KEY,
        JSON.stringify({ target: finalTargetKey, days: nextSyncedDays }),
      );
      if (username.length > 0) {
        this.cloud = { ...this.cloud, username };
        this.options.store.setKv('cloud.username', username);
      }
      return { ok: true, lastSyncAt: this.lastSyncAtValue, error: null, disabled: false };
    } catch (caught) {
      const message = formatSyncError(caught);
      this.lastErrorValue = message;
      this.dirty = true;
      this.consecutiveFailures += 1;
      const backoffMs = Math.min(MAX_BACKOFF_MS, DEBOUNCE_MS * 2 ** (this.consecutiveFailures - 1));
      this.nextRetryAt = now() + backoffMs;
      this.options.store.setKv('cloud.lastError', message);
      return { ok: false, lastSyncAt: this.lastSyncAtValue, error: message, disabled: false };
    } finally {
      this.syncing = false;
    }
  }

  private resolveDeviceIdentity(): DeviceIdentity {
    const platform = `${process.platform}-${process.arch}`;
    const defaultName = os.hostname() || 'Mac';
    const homeDir = path.dirname(this.options.configPath);
    const deviceFile = path.join(homeDir, 'device.json');

    try {
      if (existsSync(deviceFile)) {
        const parsed = JSON.parse(readFileSync(deviceFile, 'utf8')) as Record<string, unknown>;
        if (typeof parsed.deviceId === 'string' && parsed.deviceId.trim().length >= 3) {
          return {
            deviceId: parsed.deviceId.trim(),
            deviceName: typeof parsed.deviceName === 'string' && parsed.deviceName.trim() ? parsed.deviceName.trim() : defaultName,
            platform,
          };
        }
      }
    } catch {
      // Fall through to KV / generation.
    }

    const kvId = this.options.store.getKv('device.id');
    const deviceId = kvId && kvId.trim().length >= 3 ? kvId.trim() : `dev_${randomBytes(8).toString('hex')}`;
    this.options.store.setKv('device.id', deviceId);

    try {
      if (homeDir && homeDir !== '.') {
        mkdirSync(homeDir, { recursive: true, mode: 0o700 });
        writeFileSync(
          deviceFile,
          `${JSON.stringify({ deviceId, deviceName: defaultName, platform }, null, 2)}\n`,
          { mode: 0o600 },
        );
      }
    } catch {
      // Best effort: in-memory test stores still keep `device.id` in KV.
    }

    return { deviceId, deviceName: defaultName, platform };
  }
}
