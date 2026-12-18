import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { EventAggregator, SOURCE_IDS } from '@token-island/core';
import type { CloudSyncStatus, QuotaSnapshot, SourceStatus } from '@token-island/core';
import { Store } from '../src/db.js';
import { normalizeQuotaInput, scanQuotaDropDir } from '../src/quotas.js';
import { createCollectorServer } from '../src/server.js';
import { cleanupDir, createTestHome, tempDir } from './helpers.js';

const disabledCloud: CloudSyncStatus = {
  enabled: false,
  lastSyncAt: null,
  lastError: null,
  username: null,
  endpoint: null,
};

function emptyStatuses(): SourceStatus[] {
  return SOURCE_IDS.map((source) => ({
    source,
    enabled: source === 'claude' || source === 'codex',
    lastEventAt: null,
    events: 0,
    error: null,
  }));
}

test('normalizeQuotaInput parses Claude StatusLine JSON with epoch seconds and extra windows', () => {
  const now = Date.parse('2026-12-18T15:00:00.000Z');
  const snapshot = normalizeQuotaInput(
    {
      source: 'claude',
      rate_limits: {
        five_hour: { used_percentage: 42.36, resets_at: 1797610000 },
        seven_day: { used_percentage: 18, resets_at: 1798100000 },
      },
    },
    now,
  );
  assert.ok(snapshot);
  assert.equal(snapshot.id, 'claude:default');
  assert.equal(snapshot.source, 'claude');
  assert.equal(snapshot.label, 'Claude Code');
  assert.equal(snapshot.updatedAt, now);
  assert.deepEqual(
    snapshot.windows.map((w) => [w.id, w.label, w.usedPercent, w.windowMinutes, w.resetsAt]),
    [
      ['five_hour', '5h', 42.4, 300, 1797610000 * 1000],
      ['seven_day', '7d', 18, 10080, 1798100000 * 1000],
    ],
  );
});

test('Store.upsertQuota enforces monotonic latest-wins updates and ignores stale overwrites', () => {
  const dir = tempDir();
  const store = new Store(path.join(dir, 'data.db'));
  try {
    const newer: QuotaSnapshot = {
      id: 'claude:default',
      source: 'claude',
      label: 'Claude Code',
      windows: [{ id: 'five_hour', label: '5h', usedPercent: 55, windowMinutes: 300, resetsAt: null }],
      updatedAt: 2_000,
    };
    const stale: QuotaSnapshot = {
      ...newer,
      windows: [{ id: 'five_hour', label: '5h', usedPercent: 12, windowMinutes: 300, resetsAt: null }],
      updatedAt: 1_500,
    };

    assert.equal(store.upsertQuota(newer), true);
    assert.equal(store.upsertQuota(stale), false);
    const list = store.listQuotas();
    assert.equal(list.length, 1);
    assert.equal(list[0]?.windows[0]?.usedPercent, 55);
  } finally {
    store.close();
    cleanupDir(dir);
  }
});

test('scanQuotaDropDir ingests JSON drop files and ignores hidden temp files', async () => {
  const home = createTestHome();
  const store = new Store(path.join(home.home, 'data.db'));
  try {
    const quotasDir = path.join(home.home, 'quotas');
    mkdirSync(quotasDir, { recursive: true });
    writeFileSync(
      path.join(quotasDir, '.claude.json.tmp.123'),
      JSON.stringify({ source: 'claude', rate_limits: { five_hour: { used_percentage: 99 } } }),
    );
    writeFileSync(
      path.join(quotasDir, 'claude.json'),
      JSON.stringify({
        source: 'claude',
        updatedAt: 1797600000000,
        rate_limits: {
          five_hour: { used_percentage: 31, resets_at: 1797618000 },
          seven_day: { used_percentage: 14, resets_at: 1798200000 },
        },
      }),
    );

    const written = await scanQuotaDropDir(quotasDir, store);
    assert.equal(written, 1);
    const list = store.listQuotas();
    assert.equal(list.length, 1);
    assert.equal(list[0]?.id, 'claude:default');
    assert.equal(list[0]?.windows[0]?.usedPercent, 31);
  } finally {
    store.close();
    cleanupDir(home.home);
  }
});

test('http: POST /api/quota persists snapshot and exposes it in /api/quotas and /api/summary', async () => {
  const dir = tempDir();
  const store = new Store(path.join(dir, 'data.db'));
  const aggregator = new EventAggregator({ timezone: 'UTC' });
  const now = Date.parse('2026-12-18T15:10:00.000Z');

  const server = await createCollectorServer(
    {
      version: '0.5.8',
      demo: false,
      dbPath: store.path,
      startedAt: now - 10_000,
      timezone: 'UTC',
      liveWindowMs: 600_000,
      aggregator,
      sources: emptyStatuses,
      watchRoots: () => [],
      cloudStatus: () => disabledCloud,
      stats: () => ({ events: 0, lastEventAt: null }),
      quotas: () => store.listQuotas(),
      recordQuota: (snapshot) => store.upsertQuota(snapshot),
      scan: () => {},
      sync: null,
      now: () => now,
    },
    { port: 0 },
  );

  try {
    const base = `http://127.0.0.1:${server.port}`;
    const postRes = await fetch(`${base}/api/quota`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        source: 'claude',
        rate_limits: {
          five_hour: { used_percentage: 64, resets_at: 1797618000 },
          seven_day: { used_percentage: 22, resets_at: 1798200000 },
        },
      }),
    });
    assert.equal(postRes.status, 200);
    const postBody = (await postRes.json()) as { ok: boolean; quota: QuotaSnapshot };
    assert.equal(postBody.ok, true);
    assert.equal(postBody.quota.source, 'claude');

    const quotasRes = await fetch(`${base}/api/quotas`);
    assert.equal(quotasRes.status, 200);
    const quotasBody = (await quotasRes.json()) as { quotas: QuotaSnapshot[] };
    assert.equal(quotasBody.quotas.length, 1);
    assert.equal(quotasBody.quotas[0]?.windows[0]?.usedPercent, 64);

    const summaryRes = await fetch(`${base}/api/summary?range=today&days=14`);
    assert.equal(summaryRes.status, 200);
    const summaryBody = (await summaryRes.json()) as { quotas?: QuotaSnapshot[] };
    assert.equal(summaryBody.quotas?.length, 1);
    assert.equal(summaryBody.quotas?.[0]?.windows[1]?.label, '7d');

    const badRes = await fetch(`${base}/api/quota`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invalid: true }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    await server.close();
    store.close();
    cleanupDir(dir);
  }
});
