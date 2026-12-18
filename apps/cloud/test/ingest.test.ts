/**
 * API contract tests: register → ingest → me, auth, validation, latest-wins,
 * public stats, the 400 KB body limit and graceful error shapes.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  bearer,
  jsonHeaders,
  postJson,
  recentDateKeys,
  registerUser,
  request,
  sampleDay,
  startTestServer,
  todayKey,
  type TestServer,
} from './helpers.js';

let server: TestServer;

before(async () => {
  server = await startTestServer();
});

after(async () => {
  await server.cleanup();
});

test('GET /healthz reports users, days and uptime', async () => {
  const result = await request(server.baseUrl, '/healthz');
  assert.equal(result.status, 200);
  assert.match(String(result.headers.get('content-type')), /application\/json/);
  assert.equal(result.json.ok, true);
  assert.equal(typeof result.json.users, 'number');
  assert.equal(typeof result.json.days, 'number');
  assert.equal(typeof result.json.uptimeSec, 'number');
});

test('HEAD /healthz returns headers without a body', async () => {
  const result = await request(server.baseUrl, '/healthz', { method: 'HEAD' });
  assert.equal(result.status, 200);
  assert.equal(result.text, '');
});

test('POST /api/v1/register creates a random profile and returns the key once', async () => {
  const result = await postJson(server.baseUrl, '/api/v1/register', {});
  assert.equal(result.status, 201);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.match(result.json.username, /^ti-[0-9a-z]{6}$/);
  assert.match(result.json.apiKey, /^ti_[0-9a-f]{32}$/);
  assert.match(result.json.ingest, /\/api\/v1\/ingest$/);
  assert.equal(result.json.docs, `/u/${result.json.username}`);
  for (const key of ['tokens', 'cost', 'streak', 'chart', 'card']) {
    assert.equal(typeof result.json.badges[key], 'string', `badges.${key} missing`);
    assert.match(result.json.badges[key], /^http:\/\/127\.0\.0\.1:\d+\/u\//);
  }
  // The key is never returned again: /me requires it but does not echo it.
  const me = await request(server.baseUrl, '/api/v1/me', {
    headers: bearer(result.json.apiKey as string),
  });
  assert.equal(me.status, 200);
  assert.equal(me.json.username, result.json.username);
  assert.equal(me.json.apiKey, undefined);
});

test('POST /api/v1/register validates usernames and rejects duplicates', async () => {
  const first = await postJson(server.baseUrl, '/api/v1/register', {
    username: 'test-user_1',
    displayName: 'Test User',
  });
  assert.equal(first.status, 201);
  assert.equal(first.json.username, 'test-user_1');
  assert.equal(first.json.displayName, 'Test User');

  const duplicate = await postJson(server.baseUrl, '/api/v1/register', { username: 'test-user_1' });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.error.code, 'username_taken');

  for (const username of ['ab', 'Demo', 'has space', 'way-too-long-'.repeat(3), 'emoji🙂']) {
    const invalid = await postJson(server.baseUrl, '/api/v1/register', { username });
    assert.equal(invalid.status, 400, `username ${JSON.stringify(username)} should be rejected`);
    assert.equal(invalid.json.error.code, 'invalid_username');
  }
});

test('registration can be locked with an admin token', async () => {
  const locked = await startTestServer({ adminToken: 'super-secret-admin' });
  try {
    const anonymous = await postJson(locked.baseUrl, '/api/v1/register', { username: 'nope' });
    assert.equal(anonymous.status, 401);
    const wrong = await postJson(locked.baseUrl, '/api/v1/register', { username: 'nope' }, {
      authorization: 'Bearer not-the-token',
    });
    assert.equal(wrong.status, 401);
    const allowed = await postJson(locked.baseUrl, '/api/v1/register', { username: 'admin-made' }, {
      authorization: 'Bearer super-secret-admin',
    });
    assert.equal(allowed.status, 201);
  } finally {
    await locked.cleanup();
  }

  const closed = await startTestServer({ allowRegister: false });
  try {
    const disabled = await postJson(closed.baseUrl, '/api/v1/register', { username: 'nope' });
    assert.equal(disabled.status, 403);
    assert.equal(disabled.json.error.code, 'registration_disabled');
  } finally {
    await closed.cleanup();
  }
});

test('bearer authentication is required for /me and /ingest', async () => {
  const user = await registerUser(server.baseUrl, 'auth-check');

  const noHeader = await request(server.baseUrl, '/api/v1/me');
  assert.equal(noHeader.status, 401);
  assert.equal(noHeader.json.error.code, 'unauthorized');

  const badKey = await request(server.baseUrl, '/api/v1/me', {
    headers: bearer('ti_00000000000000000000000000000000'),
  });
  assert.equal(badKey.status, 401);

  const garbage = await request(server.baseUrl, '/api/v1/me', {
    headers: { authorization: 'Basic dXNlcjpwYXNz' },
  });
  assert.equal(garbage.status, 401);

  const ingestNoAuth = await postJson(server.baseUrl, '/api/v1/ingest', { days: [] });
  assert.equal(ingestNoAuth.status, 401);
});

test('POST /api/v1/ingest validates the payload with JSON 400 errors', async () => {
  const user = await registerUser(server.baseUrl, 'ingest-validation');
  const headers = bearer(user.apiKey);
  const date = todayKey();

  const cases: Array<{ payload: unknown; label: string }> = [
    { payload: {}, label: 'missing days' },
    { payload: { days: 'nope' }, label: 'days not an array' },
    { payload: { days: [null] }, label: 'day not an object' },
    { payload: { days: [{ ...sampleDay(date), date: '2026-13-40' }] }, label: 'invalid calendar date' },
    { payload: { days: [{ ...sampleDay(date), date: '24-11-2026' }] }, label: 'invalid date format' },
    { payload: { days: [{ ...sampleDay(date), inputTokens: -1 }] }, label: 'negative tokens' },
    { payload: { days: [{ ...sampleDay(date), costUsd: -0.5 }] }, label: 'negative cost' },
    { payload: { days: [{ ...sampleDay(date), messages: -2 }] }, label: 'negative messages' },
    { payload: { days: [{ ...sampleDay(date), outputTokens: 'many' }] }, label: 'string token count' },
    { payload: { days: [{ ...sampleDay(date), models: { x: -1 } }] }, label: 'negative model tokens' },
    { payload: { days: Array.from({ length: 401 }, (_, index) => sampleDay(`2025-01-${String((index % 28) + 1).padStart(2, '0')}`)) }, label: 'more than 400 days' },
  ];
  for (const testCase of cases) {
    const result = await postJson(server.baseUrl, '/api/v1/ingest', testCase.payload, headers);
    assert.equal(result.status, 400, `${testCase.label}: expected 400, got ${result.status}`);
    assert.equal(result.json.error.code, 'invalid_days', testCase.label);
    assert.equal(typeof result.json.error.message, 'string');
  }

  const invalidJson = await request(server.baseUrl, '/api/v1/ingest', {
    method: 'POST',
    body: '{not json',
    headers: jsonHeaders(headers),
  });
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidJson.json.error.code, 'invalid_json');

  const oversized = await request(server.baseUrl, '/api/v1/ingest', {
    method: 'POST',
    body: JSON.stringify({ days: [], padding: 'x'.repeat(1100 * 1024) }),
    headers: jsonHeaders(headers),
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.json.error.code, 'payload_too_large');
});

test('ingest → me round trip, idempotency and latest-wins upserts', async () => {
  const user = await registerUser(server.baseUrl, 'round-trip');
  const headers = bearer(user.apiKey);
  const [d1, d2, d3] = recentDateKeys(3);
  assert.ok(d1 && d2 && d3);
  const days = [
    sampleDay(d1, { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 100, totalTokens: 999_999, messages: 3 }),
    sampleDay(d2, { inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40, messages: 1, models: undefined }),
    sampleDay(d3, { inputTokens: 5, outputTokens: 5, cacheReadTokens: 5, cacheWriteTokens: 5, costUsd: 1.25, messages: 2 }),
  ];

  const first = await postJson(server.baseUrl, '/api/v1/ingest', { version: '0.1.0', client: 'collector', days }, headers);
  assert.equal(first.status, 200);
  assert.equal(first.json.ok, true);
  assert.equal(first.json.username, 'round-trip');
  assert.equal(first.json.days, 3);
  assert.equal(first.json.firstDate, d1);
  assert.equal(first.json.lastDate, d3);
  assert.equal(typeof first.json.lastSyncAt, 'number');

  const me = await request(server.baseUrl, '/api/v1/me', { headers });
  assert.equal(me.status, 200);
  assert.equal(me.json.days, 3);
  assert.equal(me.json.firstDate, d1);
  assert.equal(me.json.lastDate, d3);
  assert.equal(me.json.totals.totalTokens, 3600 + 100 + 20);
  assert.equal(me.json.totals.messages, 3 + 1 + 2);
  // totalTokens is recomputed from the four buckets, never trusted from the wire.
  assert.equal(me.json.totals.reasoningTokens, 150);
  assert.ok(Math.abs(me.json.totals.costUsd - 1.35) < 1e-9);

  const second = await postJson(server.baseUrl, '/api/v1/ingest', { days }, headers);
  assert.equal(second.status, 200);
  assert.equal(second.json.days, 3);
  assert.equal(second.json.totalDays, 3);
  const meAgain = await request(server.baseUrl, '/api/v1/me', { headers });
  assert.equal(meAgain.json.days, 3);
  assert.equal(meAgain.json.totals.totalTokens, 3720);

  const replacement = [
    sampleDay(d2, { inputTokens: 100, outputTokens: 100, cacheReadTokens: 100, cacheWriteTokens: 100, messages: 10 }),
  ];
  const third = await postJson(server.baseUrl, '/api/v1/ingest', { days: replacement }, headers);
  assert.equal(third.status, 200);
  const meLatest = await request(server.baseUrl, '/api/v1/me', { headers });
  assert.equal(meLatest.json.days, 3, 'latest-wins must not create a new day');
  assert.equal(meLatest.json.totals.messages, 3 + 10 + 2);
  assert.equal(meLatest.json.totals.totalTokens, 3600 + 400 + 20);
});

test('GET /api/v1/u/:user is public JSON and 404s for unknown users', async () => {
  const user = await registerUser(server.baseUrl, 'public-stats');
  const day = todayKey();
  await postJson(server.baseUrl, '/api/v1/ingest', { days: [sampleDay(day)] }, bearer(user.apiKey));

  const result = await request(server.baseUrl, '/api/v1/u/public-stats');
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.json.username, 'public-stats');
  assert.equal(result.json.daily.length, 1);
  assert.equal(result.json.daily[0].date, day);
  assert.equal(result.json.totals.totalTokens, 3600);
  assert.equal(result.json.streak.todayActive, true);
  assert.equal(result.json.models[0].model, 'claude-sonnet-4-6');
  assert.ok(Array.isArray(result.json.sources));
  assert.equal(typeof result.json.windows['30d'].totalTokens, 'number');

  const missing = await request(server.baseUrl, '/api/v1/u/nobody-here');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'not_found');
});

test('unknown users render 404 assets for badge, chart and card', async () => {
  for (const path of ['/u/missing-user/badge.svg', '/u/missing-user/chart.svg', '/u/missing-user/card.svg']) {
    const result = await request(server.baseUrl, path);
    assert.equal(result.status, 404, path);
    assert.match(String(result.headers.get('content-type')), /image\/svg\+xml/);
    assert.match(result.text, /^<svg /);
    assert.match(result.text, /unknown user|NO DATA/i);
  }
  const dashboard = await request(server.baseUrl, '/u/missing-user');
  assert.equal(dashboard.status, 404);
  assert.match(String(dashboard.headers.get('content-type')), /text\/html/);
  assert.match(dashboard.text, /Profile not found/);
});

test('unsupported methods and unknown API routes return JSON errors', async () => {
  const put = await request(server.baseUrl, '/api/v1/ingest', { method: 'PUT' });
  assert.equal(put.status, 405);
  assert.equal(put.json.error.code, 'method_not_allowed');

  const missing = await request(server.baseUrl, '/api/v1/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'not_found');

  const badPost = await postJson(server.baseUrl, '/api/v1/nope', {});
  assert.equal(badPost.status, 404);
});

test('ingest persists meta.timezone so cross-midnight UTC+8 today stats match user local date', async () => {
  // 2026-12-06T16:45:00Z === 2026-12-07T00:45:00+08:00 (Asia/Singapore)
  const crossMidnightUtcMs = Date.parse('2026-12-06T16:45:00.000Z');
  const tzServer = await startTestServer({ now: () => crossMidnightUtcMs });
  try {
    const user = await registerUser(tzServer.baseUrl, 'tz-user');
    const headers = bearer(user.apiKey);
    const ingestRes = await postJson(
      tzServer.baseUrl,
      '/api/v1/ingest',
      {
        days: [
          sampleDay('2026-12-06', { inputTokens: 1_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, messages: 2 }),
          sampleDay('2026-12-07', { inputTokens: 5_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, messages: 4 }),
        ],
        meta: { timezone: 'Asia/Singapore' },
      },
      headers,
    );
    assert.equal(ingestRes.status, 200);

    const pub = await request(tzServer.baseUrl, '/api/v1/u/tz-user');
    assert.equal(pub.status, 200);
    assert.equal(pub.json.today.date, '2026-12-07');
    assert.equal(pub.json.today.totalTokens, 5_000);
    assert.equal(pub.json.streak.current, 2);

    const meSummary = await request(tzServer.baseUrl, '/api/v1/me/summary', { headers });
    assert.equal(meSummary.status, 200);
    assert.equal(meSummary.json.today.date, '2026-12-07');
    assert.equal(meSummary.json.today.totalTokens, 5_000);
  } finally {
    await tzServer.cleanup();
  }
});

test('D1Store diff-upsert skips unchanged days and unchanged timezone writes', async () => {
  const { D1Store } = await import('../src/store/d1-store.js');
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { resolve, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const sqlite = new DatabaseSync(':memory:');
  const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../migrations');
  for (const file of ['0001_init.sql', '0002_multi_device_auth.sql', '0003_project_breakdowns.sql']) {
    const sql = readFileSync(resolve(migrationsDir, file), 'utf8').replaceAll('--> statement-breakpoint', '');
    sqlite.exec(sql);
  }

  let runWrites = 0;
  let batchWrites = 0;
  const stmtMeta = new WeakMap<object, { query: string; params: unknown[] }>();

  const wrapStmt = (query: string, params: unknown[] = []) => {
    const stmt = {
      bind(...values: unknown[]) {
        return wrapStmt(query, values);
      },
      async first<T = Record<string, unknown>>(columnName?: string) {
        const row = sqlite.prepare(query).get(...(params as [])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (columnName ? row[columnName] : row) as T;
      },
      async all<T = Record<string, unknown>>() {
        return { success: true, results: sqlite.prepare(query).all(...(params as [])) as T[] };
      },
      async run() {
        runWrites += 1;
        const info = sqlite.prepare(query).run(...(params as []));
        return { success: true, meta: { changes: Number(info.changes) } };
      },
    };
    stmtMeta.set(stmt, { query, params });
    return stmt;
  };

  const mockD1: import('../src/store/d1-store.js').D1Database = {
    prepare(query: string) {
      return wrapStmt(query);
    },
    async batch<T = Record<string, unknown>>(statements: import('../src/store/d1-store.js').D1PreparedStatement[]) {
      batchWrites += statements.length;
      return statements.map((s) => {
        const meta = stmtMeta.get(s);
        if (!meta) throw new Error('missing statement metadata');
        const info = sqlite.prepare(meta.query).run(...(meta.params as []));
        return { success: true, meta: { changes: Number(info.changes) } };
      }) as import('../src/store/d1-store.js').D1Result<T>[];
    },
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
  };

  const store = new D1Store(mockD1);
  await store.createUser({
    username: 'd1-diff',
    displayName: 'D1 Diff',
    apiKeyHash: 'hash_d1_diff',
    now: 1_000,
  });

  const day1 = {
    date: '2026-12-14',
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 200,
    cacheWriteTokens: 0,
    reasoningTokens: 10,
    totalTokens: 350,
    unpricedTokens: 0,
    costUsd: 0.01,
    messages: 2,
    models: { 'claude-sonnet-4-6': 200, 'gpt-5.2-codex': 150 },
    projects: {
      'd1-diff/alpha': { totalTokens: 200, costUsd: 0.006, messages: 1, models: { 'claude-sonnet-4-6': 200 } },
      'd1-diff/beta': { totalTokens: 150, costUsd: 0.004, messages: 1, models: { 'gpt-5.2-codex': 150 } },
    },
  };
  const day2 = {
    date: '2026-12-15',
    inputTokens: 300,
    outputTokens: 100,
    cacheReadTokens: 400,
    cacheWriteTokens: 0,
    reasoningTokens: 20,
    totalTokens: 800,
    unpricedTokens: 0,
    costUsd: 0.02,
    messages: 4,
    models: { 'gemini-4-neon': 800 },
    projects: {
      'd1-diff/alpha': { totalTokens: 800, costUsd: 0.02, messages: 4, models: { 'gemini-4-neon': 800 } },
    },
  };

  // First upsert: writes both days (device_days + days = 4 batch statements)
  batchWrites = 0;
  const r1 = await store.upsertDays('d1-diff', [day1, day2], 2_000, { deviceId: 'dev_1' });
  assert.equal(r1.written, 2);
  assert.equal(batchWrites, 4);

  // Second upsert with identical values (and reversed model/project key order): 0 writes!
  batchWrites = 0;
  const day1Reordered = {
    ...day1,
    models: { 'gpt-5.2-codex': 150, 'claude-sonnet-4-6': 200 },
    projects: {
      'd1-diff/beta': { totalTokens: 150, costUsd: 0.004, messages: 1, models: { 'gpt-5.2-codex': 150 } },
      'd1-diff/alpha': { totalTokens: 200, costUsd: 0.006, messages: 1, models: { 'claude-sonnet-4-6': 200 } },
    },
  };
  const r2 = await store.upsertDays('d1-diff', [day1Reordered, day2], 3_000, { deviceId: 'dev_1' });
  assert.equal(r2.written, 0);
  assert.equal(batchWrites, 0);

  // Multi-device additive merge preserves and sums per-project stats cleanly
  batchWrites = 0;
  const dev2Day1 = {
    ...day1,
    inputTokens: 50,
    outputTokens: 50,
    cacheReadTokens: 0,
    totalTokens: 100,
    costUsd: 0.005,
    messages: 1,
    models: { 'claude-sonnet-4-6': 100 },
    projects: {
      'd1-diff/alpha': { totalTokens: 100, costUsd: 0.005, messages: 1, models: { 'claude-sonnet-4-6': 100 } },
    },
  };
  const rDev2 = await store.upsertDays('d1-diff', [dev2Day1], 3_500, { deviceId: 'dev_2' });
  assert.equal(rDev2.written, 1);
  const merged = await store.listDays('d1-diff');
  const mergedDay1 = merged.find((d) => d.date === '2026-12-14');
  assert.equal(mergedDay1?.projects?.['d1-diff/alpha']?.totalTokens, 300);
  assert.equal(mergedDay1?.projects?.['d1-diff/alpha']?.messages, 2);
  assert.equal(mergedDay1?.projects?.['d1-diff/beta']?.totalTokens, 150);

  // Update only day2: writes only day2 (device_days + days = 2 batch statements)
  batchWrites = 0;
  const day2Updated = { ...day2, inputTokens: 350, totalTokens: 850, messages: 5 };
  const r3 = await store.upsertDays('d1-diff', [day1, day2Updated], 4_000, { deviceId: 'dev_1' });
  assert.equal(r3.written, 1);
  assert.equal(batchWrites, 2);

  // Timezone write only happens when timezone changes
  runWrites = 0;
  await store.setUserTimezone('d1-diff', 'Asia/Singapore', 5_000);
  assert.equal(runWrites, 1);
  await store.setUserTimezone('d1-diff', 'Asia/Singapore', 6_000);
  assert.equal(runWrites, 1);
  sqlite.close();
});

test('project-level stats JSON, badges, cards, charts and profile embed section', async () => {
  const user = await registerUser(server.baseUrl, 'proj-user');
  const headers = bearer(user.apiKey);
  const dates = recentDateKeys(45);
  const oldDate = dates[0]!;
  const recentDate = dates[dates.length - 1]!;

  const ingest = await postJson(
    server.baseUrl,
    '/api/v1/ingest',
    {
      days: [
        sampleDay(oldDate, {
          inputTokens: 1_000,
          outputTokens: 500,
          cacheReadTokens: 0,
          totalTokens: 1_500,
          costUsd: 0.12,
          messages: 4,
          models: { 'claude-opus-4-6': 1_500 },
          projects: {
            'proj-user/token-island': {
              totalTokens: 1_500,
              costUsd: 0.12,
              messages: 4,
              models: { 'claude-opus-4-6': 1_500 },
            },
          },
        }),
        sampleDay(recentDate, {
          inputTokens: 2_000,
          outputTokens: 1_000,
          cacheReadTokens: 2_000,
          totalTokens: 5_000,
          costUsd: 0.45,
          messages: 10,
          models: { 'claude-sonnet-4-6': 3_500, 'gpt-5.2-codex': 1_500 },
          projects: {
            'proj-user/token-island': {
              totalTokens: 3_500,
              costUsd: 0.3,
              messages: 7,
              models: { 'claude-sonnet-4-6': 3_500 },
            },
            'proj-user/other-app': {
              totalTokens: 1_500,
              costUsd: 0.15,
              messages: 3,
              models: { 'gpt-5.2-codex': 1_500 },
            },
          },
        }),
      ],
    },
    headers,
  );
  assert.equal(ingest.status, 200);

  // Full user JSON includes projects summary list
  const fullJson = await request(server.baseUrl, `/api/v1/u/${user.username}`);
  assert.equal(fullJson.status, 200);
  const fullProjects = fullJson.json.projects as Array<{ project: string; totalTokens: number }>;
  assert.equal(fullProjects.length, 2);
  assert.equal(fullProjects[0]?.project, 'proj-user/token-island');
  assert.equal(fullProjects[0]?.totalTokens, 5_000);

  // Project JSON supports exact owner/repo and short repo name
  const projJson = await request(server.baseUrl, `/api/v1/u/${user.username}?project=token-island`);
  assert.equal(projJson.status, 200);
  assert.equal(projJson.json.project, 'proj-user/token-island');
  assert.equal((projJson.json.totals as { totalTokens: number }).totalTokens, 5_000);
  assert.equal((projJson.json.totals as { messages: number }).messages, 11);

  const missingJson = await request(server.baseUrl, `/api/v1/u/${user.username}?project=does-not-exist`);
  assert.equal(missingJson.status, 404);
  assert.equal(missingJson.json.error.code, 'project_not_found');

  // Project badges default to all-time (5,000), unless &days= is specified (3,500 in last 7d)
  const badgeAll = await request(
    server.baseUrl,
    `/u/${user.username}/badge.svg?project=proj-user/token-island&metric=tokens&label=built+with`,
  );
  assert.equal(badgeAll.status, 200);
  assert.match(badgeAll.text, /built with/);
  assert.match(badgeAll.text, />5K</);

  const badge7d = await request(
    server.baseUrl,
    `/u/${user.username}/badge.svg?project=proj-user/token-island&metric=tokens&days=7`,
  );
  assert.equal(badge7d.status, 200);
  assert.match(badge7d.text, />3\.5K</);

  const badgeCost = await request(
    server.baseUrl,
    `/u/${user.username}/badge.svg?project=proj-user/token-island&metric=cost`,
  );
  assert.equal(badgeCost.status, 200);
  assert.match(badgeCost.text, /\$0\.42/);

  const badgeMessages = await request(
    server.baseUrl,
    `/u/${user.username}/badge.svg?project=proj-user/token-island&metric=messages`,
  );
  assert.equal(badgeMessages.status, 200);
  assert.match(badgeMessages.text, />11</);

  const badgeModel = await request(
    server.baseUrl,
    `/u/${user.username}/badge.svg?project=proj-user/token-island&metric=model`,
  );
  assert.equal(badgeModel.status, 200);
  assert.match(badgeModel.text, /claude-sonnet-4-6/);

  const badgeMissing = await request(
    server.baseUrl,
    `/u/${user.username}/badge.svg?project=nonexistent`,
  );
  assert.equal(badgeMissing.status, 404);
  assert.match(badgeMissing.text, /no project/);

  // Project card & charts
  const cardRes = await request(
    server.baseUrl,
    `/u/${user.username}/card.svg?project=proj-user/token-island`,
  );
  assert.equal(cardRes.status, 200);
  assert.match(cardRes.text, /proj-user\/token-island/);
  assert.match(cardRes.text, /Project Telemetry/);

  const chartRes = await request(
    server.baseUrl,
    `/u/${user.username}/chart.svg?project=proj-user/token-island&type=models&days=30`,
  );
  assert.equal(chartRes.status, 200);
  assert.match(chartRes.text, /proj-user\/token-island/);
  assert.match(chartRes.text, /claude-sonnet-4-6/);

  // Profile page renders Projects table and #embed-project section
  const pageRes = await request(server.baseUrl, `/u/${user.username}`);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.text, /id="projects"/);
  assert.match(pageRes.text, /id="embed-project"/);
  assert.match(pageRes.text, /id="embedProjectSelect"/);
  assert.match(pageRes.text, /proj-user\/token-island/);
  assert.match(pageRes.text, /Project README Widgets/);
});
