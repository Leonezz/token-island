/**
 * Official agent quota/rate-limit normalization and local drop-directory ingestion.
 *
 * Supports:
 * 1. OpenAI Codex `token_count.payload.rate_limits` (extracted passively from rollout JSONL)
 * 2. Claude Code StatusLine `rate_limits` (`five_hour`, `seven_day`, etc.)
 * 3. Canonical `QuotaSnapshot` objects via `POST /api/quota` or `$TOKEN_ISLAND_HOME/quotas/*.json`
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SOURCE_IDS, SOURCE_META } from '@token-island/core';
import type { QuotaCredits, QuotaSnapshot, QuotaWindow, SourceId } from '@token-island/core';
import type { Store } from './db.js';
import { isRecord, stringValue } from './sources/util.js';

const VALID_SOURCE_SET = new Set<string>(SOURCE_IDS);

function roundPercent(value: number): number {
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped * 10) / 10;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Converts Unix epoch seconds (`< 1e12`), epoch ms, or ISO timestamp strings to epoch ms. */
export function normalizeEpochMs(value: unknown): number | null {
  const numeric = parseFiniteNumber(value);
  if (numeric !== null) {
    if (numeric <= 0) return null;
    return numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function formatQuotaWindowLabel(windowMinutes: number | null | undefined, fallback: string): string {
  if (typeof windowMinutes !== 'number' || !Number.isFinite(windowMinutes) || windowMinutes <= 0) {
    return fallback;
  }
  const mins = Math.round(windowMinutes);
  if (mins >= 1440 && mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

function parseCodexWindow(raw: unknown, id: string): QuotaWindow | null {
  if (!isRecord(raw)) return null;
  const pct = parseFiniteNumber(raw.used_percent ?? raw.used_percentage ?? raw.usedPercent);
  if (pct === null) return null;
  const rawMinutes = parseFiniteNumber(raw.window_minutes ?? raw.windowMinutes);
  const windowMinutes = rawMinutes !== null && rawMinutes > 0 ? Math.round(rawMinutes) : null;
  const resetsAt = normalizeEpochMs(raw.resets_at ?? raw.resetsAt);
  return {
    id,
    label: formatQuotaWindowLabel(windowMinutes, id),
    usedPercent: roundPercent(pct),
    windowMinutes,
    resetsAt,
  };
}

function parseCredits(raw: unknown): QuotaCredits | null {
  if (!isRecord(raw)) return null;
  const hasCredits = raw.has_credits === true || raw.hasCredits === true;
  const unlimited = raw.unlimited === true;
  const balance = parseFiniteNumber(raw.balance);
  if (!hasCredits && !unlimited && balance === null) return null;
  return {
    hasCredits,
    unlimited,
    balance,
  };
}

/** Parses OpenAI Codex `payload.rate_limits` into a normalized `QuotaSnapshot`. */
export function parseCodexRateLimits(raw: unknown, updatedAt: number): QuotaSnapshot | null {
  if (!isRecord(raw)) return null;
  const limitId = stringValue(raw.limit_id).trim() || 'codex';
  const limitName = stringValue(raw.limit_name).trim();
  const windows: QuotaWindow[] = [];
  const primary = parseCodexWindow(raw.primary, 'primary');
  if (primary) windows.push(primary);
  const secondary = parseCodexWindow(raw.secondary, 'secondary');
  if (secondary) windows.push(secondary);

  windows.sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
  const credits = parseCredits(raw.credits);
  if (windows.length === 0 && credits === null) return null;

  const planRaw = stringValue(raw.plan_type).trim();
  const limitReachedRaw = stringValue(raw.rate_limit_reached_type).trim();
  const defaultLabel = limitId === 'codex' ? SOURCE_META.codex.label : `Codex (${limitId})`;

  return {
    id: `codex:${limitId}`,
    source: 'codex',
    label: limitName || defaultLabel,
    plan: planRaw || null,
    windows,
    credits,
    limitReached: limitReachedRaw || null,
    updatedAt: Math.max(0, Math.floor(updatedAt)),
  };
}

function claudeWindowMeta(key: string): { label: string; windowMinutes: number | null } {
  if (key === 'five_hour') return { label: '5h', windowMinutes: 300 };
  if (key === 'seven_day') return { label: '7d', windowMinutes: 10_080 };
  if (key === 'seven_day_opus') return { label: '7d Opus', windowMinutes: 10_080 };
  if (key === 'seven_day_sonnet') return { label: '7d Sonnet', windowMinutes: 10_080 };
  return { label: key.replace(/_/g, ' '), windowMinutes: null };
}

function parseClaudeRateLimits(raw: Record<string, unknown>, updatedAt: number): QuotaSnapshot | null {
  const rl = isRecord(raw.rate_limits) ? raw.rate_limits : null;
  if (!rl) return null;

  // Allow Codex-shaped rate_limits objects when wrapped inside `{ rate_limits: ... }`.
  if ('primary' in rl || 'secondary' in rl || 'limit_id' in rl) {
    return parseCodexRateLimits(rl, updatedAt);
  }

  const windows: QuotaWindow[] = [];
  for (const [key, value] of Object.entries(rl)) {
    if (!isRecord(value)) continue;
    const pct = parseFiniteNumber(value.used_percentage ?? value.used_percent ?? value.usedPercent);
    if (pct === null) continue;
    const meta = claudeWindowMeta(key);
    const explicitMinutes = parseFiniteNumber(value.window_minutes ?? value.windowMinutes);
    const windowMinutes =
      explicitMinutes !== null && explicitMinutes > 0 ? Math.round(explicitMinutes) : meta.windowMinutes;
    const label = stringValue(value.label).trim() || formatQuotaWindowLabel(windowMinutes, meta.label);
    windows.push({
      id: key,
      label,
      usedPercent: roundPercent(pct),
      windowMinutes,
      resetsAt: normalizeEpochMs(value.resets_at ?? value.resetsAt),
    });
  }
  if (windows.length === 0) return null;

  windows.sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
  const rawSource = stringValue(raw.source).trim();
  const source: SourceId = VALID_SOURCE_SET.has(rawSource) ? (rawSource as SourceId) : 'claude';
  const id = stringValue(raw.id).trim() || `${source}:default`;
  const label = stringValue(raw.label).trim() || SOURCE_META[source].label;
  const plan = stringValue(raw.plan).trim() || null;

  return {
    id,
    source,
    label,
    plan,
    windows,
    credits: parseCredits(raw.credits),
    limitReached: stringValue(raw.limitReached ?? raw.limit_reached).trim() || null,
    updatedAt: Math.max(0, Math.floor(updatedAt)),
  };
}

function parseCanonicalQuota(raw: Record<string, unknown>, updatedAt: number): QuotaSnapshot | null {
  const rawSource = stringValue(raw.source).trim();
  if (!VALID_SOURCE_SET.has(rawSource)) return null;
  const source = rawSource as SourceId;
  if (!Array.isArray(raw.windows)) return null;

  const windows: QuotaWindow[] = [];
  for (const item of raw.windows) {
    if (!isRecord(item)) continue;
    const used = parseFiniteNumber(item.usedPercent ?? item.used_percent ?? item.used_percentage);
    if (used === null) continue;
    const id = stringValue(item.id).trim() || `w${windows.length + 1}`;
    const rawMinutes = parseFiniteNumber(item.windowMinutes ?? item.window_minutes);
    const windowMinutes = rawMinutes !== null && rawMinutes > 0 ? Math.round(rawMinutes) : null;
    const label = stringValue(item.label).trim() || formatQuotaWindowLabel(windowMinutes, id);
    windows.push({
      id,
      label,
      usedPercent: roundPercent(used),
      windowMinutes,
      resetsAt: normalizeEpochMs(item.resetsAt ?? item.resets_at),
    });
  }
  const credits = parseCredits(raw.credits);
  if (windows.length === 0 && credits === null) return null;

  const id = stringValue(raw.id).trim() || `${source}:default`;
  const label = stringValue(raw.label).trim() || SOURCE_META[source].label;
  const plan = stringValue(raw.plan).trim() || null;
  const limitReached = stringValue(raw.limitReached ?? raw.limit_reached).trim() || null;

  return {
    id,
    source,
    label,
    plan,
    windows,
    credits,
    limitReached,
    updatedAt: Math.max(0, Math.floor(updatedAt)),
  };
}

/**
 * Normalizes any supported quota payload (canonical `QuotaSnapshot`, Claude
 * StatusLine JSON, or Codex `rate_limits`) into a `QuotaSnapshot`.
 */
export function normalizeQuotaInput(raw: unknown, defaultNow = Date.now()): QuotaSnapshot | null {
  if (!isRecord(raw)) return null;
  const updatedAt = normalizeEpochMs(raw.updatedAt ?? raw.updated_at) ?? Math.max(0, Math.floor(defaultNow));

  if (isRecord(raw.rate_limits)) {
    return parseClaudeRateLimits(raw, updatedAt);
  }
  if (Array.isArray(raw.windows)) {
    return parseCanonicalQuota(raw, updatedAt);
  }
  if ('primary' in raw || 'secondary' in raw || 'limit_id' in raw) {
    return parseCodexRateLimits(raw, updatedAt);
  }
  return null;
}

/** Scans `$TOKEN_ISLAND_HOME/quotas/*.json` (written by external CLI hooks) into `Store`. */
export async function scanQuotaDropDir(quotasDir: string, store: Store): Promise<number> {
  let entries;
  try {
    entries = await fs.readdir(quotasDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }

  let updated = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) continue;
    const filePath = path.join(quotasDir, entry.name);
    try {
      const [stat, text] = await Promise.all([fs.stat(filePath), fs.readFile(filePath, 'utf8')]);
      const parsed: unknown = JSON.parse(text);
      const snapshot = normalizeQuotaInput(parsed, stat.mtimeMs);
      if (snapshot && store.upsertQuota(snapshot)) updated += 1;
    } catch {
      // Drop files are written externally; never let one bad/partial file break scans.
    }
  }
  return updated;
}
