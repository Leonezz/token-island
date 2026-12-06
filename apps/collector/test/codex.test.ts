import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import { EventAggregator } from '@token-island/core';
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
