import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import { EventAggregator } from '@token-island/core';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/db.js';
import { Scanner } from '../src/scanner.js';
import { scanCodexFile } from '../src/sources/codex.js';
import {
  cleanupDir,
  createTestHome,
  discoveredFile,
  fixturePath,
  loadTestHomeConfig,
  makeContext,
  tempDir,
} from './helpers.js';
import type { FileScanInput } from '../src/sources/types.js';

test('codex: per-turn deltas, cached-token subtraction and model switches', async () => {
  const file = discoveredFile(fixturePath('codex.jsonl'));
  const ctx = makeContext('UTC');
  const input: FileScanInput = { file, prior: null, priorParserState: null, ctx, maxBytes: 1 << 20 };
  const result = await scanCodexFile(input);
  assert.equal(result.events.length, 4, 'zero delta token_count is skipped');

  const first = result.events.find((event) => event.id === 'codex:01aaaabbbb-1111-2222-3333-444455556666:3');
  assert.ok(first, 'ordinal 3 event uses the session_meta session id');
  assert.equal(first.source, 'codex');
  assert.equal(first.sessionId, '01aaaabbbb-1111-2222-3333-444455556666');
  assert.equal(first.model, 'gpt-5.2-codex');
  assert.equal(first.provider, 'openai');
  assert.equal(first.agent, 'main');
  assert.equal(first.project, 'demo-api');
  assert.equal(first.inputTokens, 2000, 'input_tokens - cached_input_tokens');
  assert.equal(first.cacheReadTokens, 8000);
  assert.equal(first.cacheWriteTokens, 0);
  assert.equal(first.outputTokens, 400);
  assert.equal(first.reasoningTokens, 150);
  assert.equal(first.totalTokens, 10400);
  assert.equal(first.date, '2026-11-20');
  assert.equal(first.hour, 9);

  const second = result.events.find((event) => event.id === 'codex:01aaaabbbb-1111-2222-3333-444455556666:4');
  assert.ok(second);
  assert.equal(second.inputTokens, 1000);
  assert.equal(second.cacheReadTokens, 4000);
  assert.equal(second.cacheWriteTokens, 100);
  assert.equal(second.outputTokens, 300);
  assert.equal(second.totalTokens, 5400);

  // ordinal 5 has no last_token_usage: delta of total_token_usage (15800 -> 19000).
  const third = result.events.find((event) => event.id === 'codex:01aaaabbbb-1111-2222-3333-444455556666:5');
  assert.ok(third, 'total_token_usage delta fallback works');
  assert.equal(third.inputTokens, 1000);
  assert.equal(third.cacheReadTokens, 2000);
  assert.equal(third.outputTokens, 200);
  assert.equal(third.reasoningTokens, 0, 'reasoning did not grow in the usage delta');
  assert.equal(third.totalTokens, 3200);

  const last = result.events.find((event) => event.id === 'codex:01aaaabbbb-1111-2222-3333-444455556666:8');
  assert.ok(last, 'delta event after a model switch');
  assert.equal(last.model, 'gpt-6.2-astra', 'latest turn_context model wins');
  assert.equal(last.totalTokens, 550);
});

test('codex: incremental rescan keeps parser state and only emits appended turns', async () => {
  const file = discoveredFile(fixturePath('codex.jsonl'));
  const ctx = makeContext('UTC');
  const first = await scanCodexFile({ file, prior: null, priorParserState: null, ctx, maxBytes: 1 << 20 });
  assert.equal(first.events.length, 4);
  assert.ok(first.parserState, 'parser state (model/cwd/session) persisted');

  const second = await scanCodexFile({
    file,
    prior: { offset: first.offset, mtimeMs: file.mtimeMs, size: file.size },
    priorParserState: first.parserState ?? null,
    ctx,
    maxBytes: 1 << 20,
  });
  assert.equal(second.events.length, 0);
  assert.equal(second.offset, first.offset);

  const state = JSON.parse(first.parserState ?? '{}') as { model?: string; sessionId?: string };
  assert.equal(state.model, 'gpt-6.2-astra');
  assert.equal(state.sessionId, '01aaaabbbb-1111-2222-3333-444455556666');
});

test('codex: subagent rollouts use their own thread id and agent_role', async () => {
  const file = discoveredFile(fixturePath('codex-subagent.jsonl'));
  const ctx = makeContext('UTC');
  const result = await scanCodexFile({ file, prior: null, priorParserState: null, ctx, maxBytes: 1 << 20 });
  assert.equal(result.events.length, 1);
  const event = result.events[0];
  assert.ok(event);
  assert.equal(event.sessionId, '01subagent-aaaa-bbbb-cccc-dddddddddddd', 'own thread id, not the parent session id');
  assert.equal(event.agent, 'worker', 'agent_role when present');
  assert.equal(event.model, 'gpt-6.2-astra');
  assert.equal(event.totalTokens, 550);
});

test('codex fixture file is hand-written JSONL (no user data)', () => {
  for (const name of ['codex.jsonl', 'codex-subagent.jsonl']) {
    const lines = readFileSync(fixturePath(name), 'utf8').trim().split('\n');
    assert.ok(lines.length >= 3);
    for (const line of lines) JSON.parse(line);
  }
});

test('codex: discovers Orca runtime and account homes, including archived-only and shared histories', async (t) => {
  const homeDir = tempDir('ti-orca-codex-');
  const store = new Store(':memory:');
  t.after(() => {
    store.close();
    cleanupDir(homeDir);
  });
  const orca = path.join(homeDir, 'Library', 'Application Support', 'orca');
  const runtime = path.join(orca, 'codex-runtime-home', 'home', 'sessions');
  const account = path.join(orca, 'codex-accounts', 'a', 'home');
  const archive = path.join(account, 'archived_sessions');
  const native = path.join(homeDir, '.codex', 'sessions');
  const config = loadConfig({ env: {}, homeDir });
  const aggregator = new EventAggregator({ timezone: 'UTC' });
  const scanner = new Scanner(store, aggregator, config);
  const fixture = readFileSync(fixturePath('codex.jsonl'), 'utf8');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(archive, { recursive: true });
  writeFileSync(path.join(runtime, 'rollout-runtime.jsonl'), fixture);
  writeFileSync(path.join(archive, 'rollout-archive.jsonl'), readFileSync(fixturePath('codex-subagent.jsonl')));
  const first = await scanner.scanAll('codex');
  assert.equal(first.newEvents, 5, 'no native .codex directory is required');
  assert.deepEqual(scanner.watchRoots(), [runtime, archive]);
  assert.equal(first.sources[0]?.enabled, true);

  // A new account, a copied rollout and a linked history appear after launch.
  const second = path.join(orca, 'codex-accounts', 'b', 'home', 'sessions');
  mkdirSync(second, { recursive: true });
  mkdirSync(native, { recursive: true });
  symlinkSync(native, path.join(account, 'sessions'), 'junction');
  writeFileSync(path.join(native, 'rollout-mirror.jsonl'), fixture);
  const file = path.join(second, 'rollout-second.jsonl');
  writeFileSync(file, fixture.replaceAll('01aaaabbbb', '02aaaabbbb'));
  const added = await scanner.scanAll('codex');
  assert.equal(added.newEvents, 4);
  assert.equal(added.sources[0]?.filesScanned, 2, 'one read of each new physical file');
  assert.deepEqual(scanner.watchRoots(), [native, runtime, archive, second]);
  assert.equal((await scanner.scanAll('codex')).sources[0]?.filesScanned, 0);

  appendFileSync(file, JSON.stringify({
    timestamp: new Date().toISOString(), type: 'event_msg', ordinal: 9,
    payload: {
      type: 'token_count',
      info: { last_token_usage: { input_tokens: 10, output_tokens: 3 } },
      rate_limits: { limit_id: 'codex', primary: { used_percent: 27, window_minutes: 300 } },
    },
  }) + '\n');
  assert.equal((await scanner.scanAll('codex')).newEvents, 1);
  assert.equal(store.listQuotas()[0]?.windows[0]?.usedPercent, 27);
  assert.equal(store.countEvents(), 10);
  assert.equal(aggregator.finalize({ range: 'all' }).totals.totalTokens, 2 * 19_550 + 550 + 13);
  assert.ok([...store.iterateEvents()].every((event) => event.source === 'codex'));
});

test('codex: discovers an Orca home with only a versioned index and no standard history directories', async (t) => {
  const homeDir = tempDir('ti-orca-index-');
  const store = new Store(':memory:');
  t.after(() => {
    store.close();
    cleanupDir(homeDir);
  });
  const account = path.join(homeDir, '.local', 'share', 'orca', 'codex-accounts', 'indexed', 'home');
  const rollout = path.join(account, 'history', 'rollout-indexed.jsonl');
  mkdirSync(path.dirname(rollout), { recursive: true });
  writeFileSync(rollout, readFileSync(fixturePath('codex-subagent.jsonl')));
  writeFileSync(path.join(account, 'state_5.sqlite'), '');
  const dbPath = path.join(account, 'state_10.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE threads (rollout_path TEXT, tokens_used INTEGER, updated_at INTEGER, updated_at_ms INTEGER)');
    const now = Date.now();
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(rollout, 550, Math.floor(now / 1000), now);
  } finally {
    db.close();
  }

  const config = loadConfig({ homeDir, env: {} });
  const scanner = new Scanner(store, new EventAggregator({ timezone: 'UTC' }), config);
  assert.equal((await scanner.scanAll('codex')).newEvents, 1);
  assert.deepEqual(scanner.watchRoots(), [dbPath]);
  assert.equal((await scanner.scanAll('codex')).sources[0]?.filesScanned, 0);
});

test('codex: scans .jsonl.zst compressed rollouts, archived_sessions, state_5.sqlite index and skips duplicate snapshots', async () => {
  const zstdCompress = (zlib as { zstdCompressSync?: (input: Buffer) => Buffer }).zstdCompressSync;
  if (typeof zstdCompress !== 'function') return;

  const home = createTestHome();
  try {
    const codexRoot = home.codexDir;
    const recentSessionDir = path.join(codexRoot, 'sessions', '2026', '12', '06');
    const archivedDir = path.join(codexRoot, 'archived_sessions');
    mkdirSync(recentSessionDir, { recursive: true });
    mkdirSync(archivedDir, { recursive: true });

    const nowMs = Date.now();
    const iso1 = new Date(nowMs - 10_000).toISOString();
    const iso2 = new Date(nowMs - 5_000).toISOString();

    const zstRolloutJsonl = [
      JSON.stringify({
        timestamp: iso1,
        ordinal: 0,
        type: 'session_meta',
        payload: { session_id: '01zst000-1111-2222-3333-444455556666', cwd: '/Users/fixture/zst-proj', model_provider: 'openai' },
      }),
      JSON.stringify({
        timestamp: iso1,
        ordinal: 1,
        type: 'turn_context',
        payload: { model: 'gpt-5.2-codex', cwd: '/Users/fixture/zst-proj' },
      }),
      JSON.stringify({
        timestamp: iso1,
        ordinal: 2,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 5_000, cached_input_tokens: 4_000, cache_write_input_tokens: 0, output_tokens: 300, reasoning_output_tokens: 100, total_tokens: 5_300 },
            last_token_usage: { input_tokens: 5_000, cached_input_tokens: 4_000, cache_write_input_tokens: 0, output_tokens: 300, reasoning_output_tokens: 100, total_tokens: 5_300 },
          },
        },
      }),
      // Duplicate snapshot at compaction boundary: identical total_token_usage + repeated last_token_usage -> must be skipped!
      JSON.stringify({
        timestamp: iso2,
        ordinal: 3,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 5_000, cached_input_tokens: 4_000, cache_write_input_tokens: 0, output_tokens: 300, reasoning_output_tokens: 100, total_tokens: 5_300 },
            last_token_usage: { input_tokens: 5_000, cached_input_tokens: 4_000, cache_write_input_tokens: 0, output_tokens: 300, reasoning_output_tokens: 100, total_tokens: 5_300 },
          },
        },
      }),
    ].join('\n') + '\n';

    const uncompressedRefPath = path.join(
      recentSessionDir,
      'rollout-2026-12-06T12-00-00-01zst000-1111-2222-3333-444455556666.jsonl',
    );
    writeFileSync(`${uncompressedRefPath}.zst`, zstdCompress(Buffer.from(zstRolloutJsonl, 'utf8')));

    const archivedJsonl = [
      JSON.stringify({
        timestamp: iso2,
        ordinal: 0,
        type: 'session_meta',
        payload: { session_id: '01arch00-1111-2222-3333-444455556666', cwd: '/Users/fixture/arch-proj', model_provider: 'openai' },
      }),
      JSON.stringify({
        timestamp: iso2,
        ordinal: 1,
        type: 'turn_context',
        payload: { model: 'gpt-5.2-codex', cwd: '/Users/fixture/arch-proj' },
      }),
      JSON.stringify({
        timestamp: iso2,
        ordinal: 2,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 2_000, cached_input_tokens: 1_500, cache_write_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 0, total_tokens: 2_200 },
            last_token_usage: { input_tokens: 2_000, cached_input_tokens: 1_500, cache_write_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 0, total_tokens: 2_200 },
          },
        },
      }),
    ].join('\n') + '\n';
    const archivedZstPath = path.join(
      archivedDir,
      'rollout-2026-12-06T11-00-00-01arch00-1111-2222-3333-444455556666.jsonl.zst',
    );
    writeFileSync(archivedZstPath, zstdCompress(Buffer.from(archivedJsonl, 'utf8')));

    // Index in state_5.sqlite pointing at the `.jsonl` path before `.zst` suffix
    const stateDb = new DatabaseSync(path.join(codexRoot, 'state_5.sqlite'));
    stateDb.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        rollout_path TEXT,
        tokens_used INTEGER,
        updated_at INTEGER,
        updated_at_ms INTEGER
      );
    `);
    stateDb
      .prepare('INSERT INTO threads (id, rollout_path, tokens_used, updated_at, updated_at_ms) VALUES (?, ?, ?, ?, ?)')
      .run('01zst000-1111-2222-3333-444455556666', uncompressedRefPath, 5_300, Math.floor(nowMs / 1000), nowMs);
    stateDb.close();

    const config = loadTestHomeConfig(home.home);
    const store = new Store(config.dbPath);
    try {
      const aggregator = new EventAggregator({ timezone: 'UTC' });
      const scanner = new Scanner(store, aggregator, config);
      scanner.init();

      const pass1 = await scanner.scanAll('codex');
      assert.equal(pass1.newEvents, 2, '1 from sessions/*.jsonl.zst + 1 from archived_sessions/*.jsonl.zst');
      const summary = aggregator.finalize({ range: 'all' });
      assert.equal(summary.totals.totalTokens, 5_300 + 2_200);

      // Second pass must skip unchanged .jsonl.zst files cleanly
      const pass2 = await scanner.scanAll('codex');
      assert.equal(pass2.newEvents, 0);
      assert.equal(pass2.sources[0]?.filesScanned, 0);
    } finally {
      store.close();
    }
  } finally {
    cleanupDir(home.home);
  }
});

test('codex parser extracts rate_limits into QuotaSnapshot even with null info or duplicate totals', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'rollout-2026-12-18T00-15-34-01a284c9-97de-7ac3-8ef2-836868d8bb8e.jsonl');
    const lines = [
      JSON.stringify({
        timestamp: '2026-12-18T10:00:00.000Z',
        type: 'session_meta',
        payload: { id: '01a284c9-97de-7ac3-8ef2-836868d8bb8e', model_provider: 'openai' },
      }),
      JSON.stringify({
        timestamp: '2026-12-18T10:01:00.000Z',
        type: 'event_msg',
        ordinal: 1,
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 30, total_tokens: 130 },
            total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 30, total_tokens: 130 },
          },
          rate_limits: {
            limit_id: 'codex',
            limit_name: null,
            primary: { used_percent: 42, window_minutes: 300, resets_at: 1797882727 },
            secondary: { used_percent: 96, window_minutes: 10080, resets_at: 1797999999 },
            credits: { has_credits: true, unlimited: false, balance: '24540.3028175' },
            plan_type: 'pro',
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-18T10:02:00.000Z',
        type: 'event_msg',
        ordinal: 2,
        payload: {
          type: 'token_count',
          info: null,
          rate_limits: {
            limit_id: 'codex',
            primary: { used_percent: 97, window_minutes: 10080, resets_at: 1797882727 },
            secondary: null,
            credits: { has_credits: true, unlimited: false, balance: '24500.5' },
            plan_type: 'pro',
          },
        },
      }),
    ];
    writeFileSync(file, `${lines.join('\n')}\n`);

    const scan = await scanCodexFile({
      file: discoveredFile(file),
      prior: null,
      priorParserState: null,
      ctx: makeContext('UTC'),
      maxBytes: 1024 * 1024,
    });
    assert.equal(scan.events.length, 1);
    assert.equal(scan.quotas?.length, 1);
    const q = scan.quotas?.[0];
    assert.equal(q?.id, 'codex:codex');
    assert.equal(q?.source, 'codex');
    assert.equal(q?.plan, 'pro');
    assert.equal(q?.updatedAt, Date.parse('2026-12-18T10:02:00.000Z'));
    assert.equal(q?.windows.length, 1);
    assert.equal(q?.windows[0]?.label, '7d');
    assert.equal(q?.windows[0]?.usedPercent, 97);
    assert.equal(q?.windows[0]?.resetsAt, 1797882727 * 1000);
    assert.equal(q?.credits?.balance, 24500.5);
  } finally {
    cleanupDir(dir);
  }
});
