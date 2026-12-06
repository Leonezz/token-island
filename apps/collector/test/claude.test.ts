import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { EventAggregator } from '@token-island/core';
import { Store } from '../src/db.js';
import { Scanner } from '../src/scanner.js';
import { scanClaudeFile } from '../src/sources/claude.js';
import {
  cleanupDir,
  createTestHome,
  discoveredFile,
  fixturePath,
  loadTestHomeConfig,
  makeContext,
} from './helpers.js';
import type { FileScanInput } from '../src/sources/types.js';

test('claude: parses assistant usage, dedupes message.id and skips synthetic/zero rows', async () => {
  const file = discoveredFile(fixturePath('claude.jsonl'));
  const input: FileScanInput = {
    file,
    prior: null,
    priorParserState: null,
    ctx: makeContext('UTC'),
    maxBytes: 1024 * 1024,
  };
  const result = await scanClaudeFile(input);
  assert.equal(result.events.length, 3, 'duplicate msg_fixture_1 collapsed, synthetic/zero skipped');
  assert.equal(result.offset, file.size, 'consumed every complete line');
  assert.equal(result.more, false);

  const first = result.events.find((event) => event.id === 'claude:msg_fixture_1');
  assert.ok(first, 'first message present');
  assert.equal(first.source, 'claude');
  assert.equal(first.sessionId, 'session-fixture-1');
  assert.equal(first.model, 'claude-sonnet-4-6');
  assert.equal(first.provider, 'anthropic');
  assert.equal(first.agent, 'main');
  assert.equal(first.project, 'demo-app');
  assert.equal(first.cwd, '/Users/fixture/projects/demo-app');
  assert.equal(first.inputTokens, 12);
  assert.equal(first.outputTokens, 250);
  assert.equal(first.cacheReadTokens, 2000);
  assert.equal(first.cacheWriteTokens, 1000);
  assert.equal(first.reasoningTokens, 100);
  assert.equal(first.totalTokens, 3262, 'total = input + output + cacheRead + cacheWrite');
  assert.equal(first.date, '2026-11-20');
  assert.equal(first.hour, 10);
  assert.equal(first.costUsd, 0.008136, 'core pricing: sonnet list price');

  const sidechain = result.events.find((event) => event.id === 'claude:msg_fixture_2');
  assert.ok(sidechain);
  assert.equal(sidechain.agent, 'subagent');
  assert.equal(sidechain.model, 'claude-opus-4-6');

  const pretty = result.events.find((event) => event.id === 'claude:msg_fixture_5');
  assert.ok(pretty, 'pretty-printed JSON line is parsed too');
  assert.equal(pretty.model, 'claude-haiku-4-5');
  assert.equal(pretty.totalTokens, 15);
});

test('claude: incremental rescan from the persisted offset emits nothing new', async () => {
  const file = discoveredFile(fixturePath('claude.jsonl'));
  const ctx = makeContext('UTC');
  const first = await scanClaudeFile({ file, prior: null, priorParserState: null, ctx, maxBytes: 1 << 20 });
  assert.equal(first.events.length, 3);
  const second = await scanClaudeFile({
    file,
    prior: { offset: first.offset, mtimeMs: file.mtimeMs, size: file.size },
    priorParserState: null,
    ctx,
    maxBytes: 1 << 20,
  });
  assert.equal(second.events.length, 0);
  assert.equal(second.offset, first.offset);
});

test('claude fixture file is hand-written JSONL (no user data)', () => {
  const lines = readFileSync(fixturePath('claude.jsonl'), 'utf8').trim().split('\n');
  assert.ok(lines.length >= 5);
  for (const line of lines) JSON.parse(line);
});

test('claude: merges multi-line streaming usage for the same message.id within and across scan passes', async () => {
  const home = createTestHome();
  try {
    const projectDir = path.join(home.claudeDir, 'projects', '-Users-fixture-demo');
    mkdirSync(projectDir, { recursive: true });
    const sessionFile = path.join(projectDir, 'sess-stream-1.jsonl');
    const ts = new Date().toISOString();

    // Pass 1 sees only the initial streaming block (`output_tokens: 8`, no thinking_tokens yet)
    writeFileSync(
      sessionFile,
      `${JSON.stringify({
        type: 'assistant',
        timestamp: ts,
        sessionId: 'sess-stream-1',
        cwd: '/Users/fixture/demo',
        message: {
          id: 'msg_stream_01',
          model: 'claude-sonnet-4-6',
          usage: {
            input_tokens: 2,
            cache_creation_input_tokens: 6_465,
            cache_read_input_tokens: 128_012,
            output_tokens: 8,
          },
        },
      })}\n`,
    );

    const config = loadTestHomeConfig(home.home);
    const store = new Store(config.dbPath);
    try {
      const aggregator = new EventAggregator({ timezone: 'UTC' });
      const scanner = new Scanner(store, aggregator, config);
      scanner.init();

      const pass1 = await scanner.scanAll('claude');
      assert.equal(pass1.newEvents, 1);
      const summary1 = aggregator.finalize({ range: 'all' });
      assert.equal(summary1.totals.messages, 1);
      assert.equal(summary1.totals.outputTokens, 8);
      assert.equal(summary1.totals.reasoningTokens, 0);

      // Pass 2 sees intermediate + final streaming blocks for the same `msg_stream_01`
      appendFileSync(
        sessionFile,
        `${JSON.stringify({
          type: 'assistant',
          timestamp: ts,
          sessionId: 'sess-stream-1',
          cwd: '/Users/fixture/demo',
          message: {
            id: 'msg_stream_01',
            model: 'claude-sonnet-4-6',
            usage: {
              input_tokens: 2,
              cache_creation_input_tokens: 6_465,
              cache_read_input_tokens: 128_012,
              output_tokens: 45,
            },
          },
        })}\n${JSON.stringify({
          type: 'assistant',
          timestamp: ts,
          sessionId: 'sess-stream-1',
          cwd: '/Users/fixture/demo',
          message: {
            id: 'msg_stream_01',
            model: 'claude-sonnet-4-6',
            usage: {
              input_tokens: 2,
              cache_creation_input_tokens: 6_465,
              cache_read_input_tokens: 128_012,
              output_tokens: 267,
              output_tokens_details: { thinking_tokens: 92 },
            },
          },
        })}\n`,
      );

      const pass2 = await scanner.scanAll('claude');
      assert.equal(pass2.newEvents, 0, 'message count must not increase for same message.id');
      assert.equal(pass2.updatedEvents, 1, 'existing row upgraded monotonically');
      assert.equal(store.countEvents(), 1);

      const summary2 = aggregator.finalize({ range: 'all' });
      assert.equal(summary2.totals.messages, 1);
      assert.equal(summary2.totals.outputTokens, 267);
      assert.equal(summary2.totals.reasoningTokens, 92);
      assert.equal(summary2.totals.totalTokens, 2 + 6_465 + 128_012 + 267);
    } finally {
      store.close();
    }
  } finally {
    cleanupDir(home.home);
  }
});
