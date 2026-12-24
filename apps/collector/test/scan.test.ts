import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { EventAggregator } from '@token-island/core';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/db.js';
import { Scanner } from '../src/scanner.js';
import {
  assistantLine,
  cleanupDir,
  createTestHome,
  loadTestHomeConfig,
  tempDir,
  writeClaudeSession,
} from './helpers.js';

test('scanner: Orca Claude profiles pick up isolated projects and transcripts, skipping aliases and unrelated logs', async (t) => {
  const homeDir = tempDir('ti-orca-claude-');
  const store = new Store(':memory:');
  t.after(() => {
    store.close();
    cleanupDir(homeDir);
  });
  const orca = path.join(homeDir, '.config', 'orca');
  const first = path.join(orca, 'claude-profiles', 'first', 'home');
  const second = path.join(orca, 'claude-profiles', 'second', 'home');
  const native = path.join(homeDir, '.claude');
  writeClaudeSession(native, 'project', 'session.jsonl', [assistantLine('shared')]);
  writeClaudeSession(first, 'project', 'session.jsonl', [assistantLine('shared'), assistantLine('first')]);
  const transcripts = path.join(second, 'transcripts');
  mkdirSync(transcripts, { recursive: true });
  symlinkSync(path.join(native, 'projects'), path.join(second, 'projects'), 'junction');
  symlinkSync(path.join(orca, 'missing'), path.join(orca, 'claude-profiles', 'broken'), 'junction');
  writeFileSync(path.join(transcripts, 'session.jsonl'), assistantLine('second') + '\n');
  writeFileSync(path.join(first, 'unrelated.jsonl'), assistantLine('ignored') + '\n');
  const config = loadConfig({ env: {}, homeDir });
  const scanner = new Scanner(store, new EventAggregator({ timezone: 'UTC' }), config);
  const pass = await scanner.scanAll('claude');
  assert.equal(pass.newEvents, 3);
  assert.equal(pass.sources[0]?.filesScanned, 3);
  assert.deepEqual(scanner.watchRoots(), [path.join(native, 'projects'), path.join(first, 'projects'), transcripts]);
  assert.equal((await scanner.scanAll('claude')).bytesRead, 0);
});

test('scanner: per-source overrides and disabled sources exclude Orca, even under a custom data path', async (t) => {
  const homeDir = tempDir('ti-orca-pinned-');
  const store = new Store(':memory:');
  t.after(() => {
    store.close();
    cleanupDir(homeDir);
  });
  const orca = path.join(homeDir, 'custom Orca');
  const profile = path.join(orca, 'claude-profiles', 'a', 'home');
  const pinned = path.join(homeDir, 'pinned');
  writeClaudeSession(profile, 'project', 'session.jsonl', [assistantLine('orca')]);
  writeClaudeSession(pinned, 'project', 'session.jsonl', [assistantLine('manual')]);
  const sessions = path.join(orca, 'codex-accounts', 'a', 'home', 'sessions');
  mkdirSync(sessions, { recursive: true });
  mkdirSync(path.join(orca, 'agy-sessions', 'slot', 'brain'), { recursive: true });
  const data = path.join(orca, 'managed-data-accounts', 'opencode', 'a', 'data', 'opencode');
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, 'opencode.db'), 'disabled');
  const env = { TOKEN_ISLAND_HOME: homeDir, ORCA_USER_DATA_PATH: orca };
  writeFileSync(path.join(homeDir, 'config.json'), JSON.stringify({
    paths: { claude: pinned, antigravity: '~/manual-agy' },
    sources: { codex: false, opencode: false },
  }));
  const scanner = new Scanner(store, new EventAggregator(), loadConfig({ env, homeDir }));
  assert.equal((await scanner.scanAll()).newEvents, 1);
  assert.deepEqual([...store.iterateEvents()].map((event) => event.id), ['claude:manual']);
  assert.deepEqual(scanner.watchRoots(), [path.join(pinned, 'projects')]);
  writeFileSync(path.join(homeDir, 'config.json'), JSON.stringify({ paths: { codex: '~/custom-codex' } }));
  const unpinned = new Scanner(store, new EventAggregator(), loadConfig({ env, homeDir }));
  assert.equal((await unpinned.scanAll('claude')).newEvents, 1);
  assert.ok(unpinned.watchRoots().includes(path.join(profile, 'projects')));
  assert.ok(!unpinned.watchRoots().includes(sessions));
});

test('scanner: incremental claude scan persists offsets and never duplicates rows', async () => {
  const home = createTestHome();
  try {
    const file = writeClaudeSession(home.claudeDir, 'demo-project', 'session-1.jsonl', [
      assistantLine('msg_inc_1'),
      assistantLine('msg_inc_2'),
    ]);
    const config = loadTestHomeConfig(home.home);
    const store = new Store(config.dbPath);
    try {
      const aggregator = new EventAggregator({ timezone: config.timezone });
      const scanner = new Scanner(store, aggregator, config, { concurrency: 2, fileBudgetBytes: 1 << 20 });
      scanner.init();

      const pass1 = await scanner.scanAll();
      assert.equal(pass1.newEvents, 2);
      assert.equal(store.countEvents(), 2);
      assert.equal(aggregator.size, 2);
      const state1 = store.getFileState(file);
      assert.ok(state1);
      assert.equal(state1.offset, statSync(file).size);

      // Unchanged file: nothing re-read, nothing inserted.
      const pass2 = await scanner.scanAll();
      assert.equal(pass2.newEvents, 0);
      assert.equal(store.countEvents(), 2);

      // Appended complete line is consumed exactly once.
      appendFileSync(file, assistantLine('msg_inc_3') + '\n');
      const pass3 = await scanner.scanAll();
      assert.equal(pass3.newEvents, 1);
      assert.equal(store.countEvents(), 3);
      const state3 = store.getFileState(file);
      assert.ok(state3);
      assert.equal(state3.offset, statSync(file).size);

      // Duplicate provider id (re-logged message) is ignored by the primary key.
      appendFileSync(file, assistantLine('msg_inc_3') + '\n');
      const pass4 = await scanner.scanAll();
      assert.equal(pass4.newEvents, 0);
      assert.equal(store.countEvents(), 3);

      // Truncated/rotated file resets the offset and is safely re-read.
      writeFileSync(file, `${assistantLine('msg_inc_1')}\n${assistantLine('msg_inc_4')}\n`);
      const pass5 = await scanner.scanAll();
      assert.equal(pass5.newEvents, 1, 're-read msg_inc_1 deduped, msg_inc_4 is new');
      assert.equal(store.countEvents(), 4);
      assert.equal(store.getFileState(file)?.offset, statSync(file).size);

      const summary = aggregator.finalize({ range: 'all' });
      assert.equal(summary.totals.messages, 4);
      assert.equal(summary.totals.totalTokens, 4 * 15);

      const claude = scanner.getStatuses().find((status) => status.source === 'claude');
      assert.ok(claude);
      assert.equal(claude.enabled, true);
      assert.equal(claude.events, 4);
      assert.equal(claude.error, null);
      assert.ok(claude.lastEventAt && claude.lastEventAt > 0);
      const codex = scanner.getStatuses().find((status) => status.source === 'codex');
      assert.ok(codex);
      assert.equal(codex.enabled, false, 'missing root is disabled without error');
      assert.equal(codex.error, null);
    } finally {
      store.close();
    }
  } finally {
    cleanupDir(home.home);
  }
});

test('scanner: per-file byte budget drains in bounded passes without duplicates', async () => {
  const home = createTestHome();
  try {
    const lines = Array.from({ length: 10 }, (_, index) => assistantLine(`msg_budget_${index}`));
    const file = writeClaudeSession(home.claudeDir, 'budget-project', 'session.jsonl', lines);
    const config = loadTestHomeConfig(home.home);
    const store = new Store(config.dbPath);
    try {
      const aggregator = new EventAggregator({ timezone: config.timezone });
      const scanner = new Scanner(store, aggregator, config, { concurrency: 1, fileBudgetBytes: 250 });
      scanner.init();
      const passes = await scanner.drain(50);
      assert.ok(passes.length >= 2, `expected multiple bounded passes, got ${passes.length}`);
      assert.equal(passes.reduce((sum, pass) => sum + pass.newEvents, 0), 10);
      assert.equal(store.countEvents(), 10);
      assert.equal(aggregator.size, 10);
      const state = store.getFileState(file);
      assert.ok(state);
      assert.equal(state.offset, statSync(file).size);
    } finally {
      store.close();
    }
  } finally {
    cleanupDir(home.home);
  }
});

test('scanner: files older than backfillDays are skipped until they change', async () => {
  const home = createTestHome({ backfillDays: 30 });
  try {
    const file = writeClaudeSession(home.claudeDir, 'old-project', 'old.jsonl', [assistantLine('msg_old_1')]);
    const old = Date.now() - 60 * 24 * 60 * 60 * 1000;
    utimesSync(file, new Date(old), new Date(old));
    const config = loadTestHomeConfig(home.home);
    const store = new Store(config.dbPath);
    try {
      const aggregator = new EventAggregator({ timezone: config.timezone });
      const scanner = new Scanner(store, aggregator, config);
      scanner.init();
      const skipped = await scanner.scanAll();
      assert.equal(skipped.newEvents, 0);
      assert.equal(store.countEvents(), 0);
      assert.equal(store.getFileState(file), null, 'old out-of-backfill file is not tracked');

      const now = new Date();
      utimesSync(file, now, now);
      const scanned = await scanner.scanAll();
      assert.equal(scanned.newEvents, 1);
      assert.equal(store.countEvents(), 1);
    } finally {
      store.close();
    }
  } finally {
    cleanupDir(home.home);
  }
});

test('scanner: codex incremental scan continues the model/session state', async () => {
  const home = createTestHome();
  try {
    const dir = `${home.codexDir}/sessions/2026/11/20`;
    mkdirSync(dir, { recursive: true });
    const file = `${dir}/rollout-2026-11-20T09-00-00-01c0ffee-1111-2222-3333-444455556666.jsonl`;
    writeFileSync(file, '');
    const config = loadTestHomeConfig(home.home);
    const store = new Store(config.dbPath);
    try {
      const aggregator = new EventAggregator({ timezone: config.timezone });
      const scanner = new Scanner(store, aggregator, config);
      scanner.init();
      assert.equal((await scanner.scanAll()).newEvents, 0);
      appendFileSync(
        file,
        `${JSON.stringify({
          timestamp: '2026-11-20T09:00:00.000Z',
          ordinal: 0,
          type: 'session_meta',
          payload: {
            session_id: '01c0ffee-1111-2222-3333-444455556666',
            id: '01c0ffee-1111-2222-3333-444455556666',
            cwd: '/Users/fixture/projects/incremental-codex',
            model_provider: 'openai',
            thread_source: 'user',
          },
        })}\n${JSON.stringify({
          timestamp: '2026-11-20T09:00:01.000Z',
          ordinal: 1,
          type: 'turn_context',
          payload: { model: 'gpt-6.2-astra', cwd: '/Users/fixture/projects/incremental-codex' },
        })}\n`,
      );
      assert.equal((await scanner.scanAll()).newEvents, 0, 'no usage yet');
      appendFileSync(
        file,
        `${JSON.stringify({
          timestamp: '2026-11-20T09:00:05.000Z',
          ordinal: 2,
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: 1000,
                cached_input_tokens: 400,
                cache_write_input_tokens: 0,
                output_tokens: 100,
                reasoning_output_tokens: 0,
                total_tokens: 1100,
              },
              last_token_usage: {
                input_tokens: 1000,
                cached_input_tokens: 400,
                cache_write_input_tokens: 0,
                output_tokens: 100,
                reasoning_output_tokens: 0,
                total_tokens: 1100,
              },
            },
          },
        })}\n`,
      );
      const pass = await scanner.scanAll();
      assert.equal(pass.newEvents, 1);
      const event = [...store.iterateEvents()][0];
      assert.ok(event);
      assert.equal(event.model, 'gpt-6.2-astra');
      assert.equal(event.sessionId, '01c0ffee-1111-2222-3333-444455556666');
      assert.equal(event.inputTokens, 600);
      assert.equal(event.cacheReadTokens, 400);
      assert.equal(event.totalTokens, 1100);
      assert.equal(event.project, 'incremental-codex');
    } finally {
      store.close();
    }
  } finally {
    cleanupDir(home.home);
  }
});
