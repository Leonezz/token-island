/**
 * OpenAI Codex parser — `~/.codex/sessions/**\/rollout-*.jsonl(.zst)` and
 * `~/.codex/archived_sessions/**\/rollout-*.jsonl(.zst)`.
 *
 * Usage lives in `event_msg` / `token_count` events and is a per-turn delta
 * (`payload.info.last_token_usage`); OpenAI reports cached prompt tokens inside
 * `input_tokens`, so we subtract them to follow the shared normalized shape.
 * Recent Codex releases compress idle/archived rollouts into `.jsonl.zst` and
 * index active/historical threads in `~/.codex/state_*.sqlite` (`threads`),
 * which lets discovery skip tens of thousands of zero-token rollout files.
 */

import { existsSync, promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { QuotaSnapshot, UsageEvent } from '@token-island/core';
import { parseCodexRateLimits } from '../quotas.js';
import { readLinesFromOffset } from '../stream.js';
import { decompressZstdFile } from '../zstd.js';
import type { DiscoveredFile, FileScanInput, FileScanResult, JsonlSourceSpec, SourceContext } from './types.js';
import {
  buildUsageEvent,
  isRecord,
  nonNegativeInt,
  parseTimestamp,
  startOffsetFor,
  stringValue,
  sumTokens,
} from './util.js';

const SESSION_META_MARKER = Buffer.from('"session_meta"');
const TURN_CONTEXT_MARKER = Buffer.from('"turn_context"');
const TOKEN_COUNT_MARKER = Buffer.from('"token_count"');
const UUID_FILE_PATTERN =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i;
const STATE_DB_PATTERN = /^state_(\d+)\.sqlite$/;
const YEAR_DIR_RE = /^\d{4}$/;
const TWO_DIGIT_DIR_RE = /^\d{2}$/;

interface RawUsage {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}

interface CodexParserState {
  version: 1;
  /** Session identity used in the dedupe id (per-file unique). */
  sessionId: string;
  cwd: string;
  model: string;
  provider: string;
  agent: string;
  /** Identity/agent are fixed by the first `session_meta` line only. */
  hasSessionMeta: boolean;
  /** Previous cumulative `total_token_usage`, for delta fallback. */
  lastTotal: RawUsage | null;
}

function emptyState(): CodexParserState {
  return {
    version: 1,
    sessionId: '',
    cwd: '',
    model: '',
    provider: '',
    agent: 'main',
    hasSessionMeta: false,
    lastTotal: null,
  };
}

function readRawUsage(value: Record<string, unknown>): RawUsage {
  return {
    input_tokens: nonNegativeInt(value.input_tokens),
    cached_input_tokens: nonNegativeInt(value.cached_input_tokens),
    cache_write_input_tokens: nonNegativeInt(value.cache_write_input_tokens),
    output_tokens: nonNegativeInt(value.output_tokens),
    reasoning_output_tokens: nonNegativeInt(value.reasoning_output_tokens),
    total_tokens: nonNegativeInt(value.total_tokens),
  };
}

function subtractUsage(total: RawUsage, previous: RawUsage): RawUsage {
  return {
    input_tokens: Math.max(0, total.input_tokens - previous.input_tokens),
    cached_input_tokens: Math.max(0, total.cached_input_tokens - previous.cached_input_tokens),
    cache_write_input_tokens: Math.max(0, total.cache_write_input_tokens - previous.cache_write_input_tokens),
    output_tokens: Math.max(0, total.output_tokens - previous.output_tokens),
    reasoning_output_tokens: Math.max(0, total.reasoning_output_tokens - previous.reasoning_output_tokens),
    total_tokens: Math.max(0, total.total_tokens - previous.total_tokens),
  };
}

function isSameUsage(a: RawUsage, b: RawUsage): boolean {
  return (
    a.input_tokens === b.input_tokens &&
    a.cached_input_tokens === b.cached_input_tokens &&
    a.cache_write_input_tokens === b.cache_write_input_tokens &&
    a.output_tokens === b.output_tokens &&
    a.reasoning_output_tokens === b.reasoning_output_tokens &&
    a.total_tokens === b.total_tokens
  );
}

/** OpenAI reports cached prompt tokens *inside* input tokens. */
function normalizeUsage(raw: RawUsage): {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
} {
  return {
    inputTokens: Math.max(0, raw.input_tokens - raw.cached_input_tokens),
    outputTokens: raw.output_tokens,
    cacheReadTokens: raw.cached_input_tokens,
    cacheWriteTokens: raw.cache_write_input_tokens,
    reasoningTokens: raw.reasoning_output_tokens,
  };
}

function fileUuid(filePath: string): string {
  const base = path.basename(filePath);
  const match = UUID_FILE_PATTERN.exec(base);
  if (match && match[1]) return match[1];
  if (base.toLowerCase().endsWith('.jsonl.zst')) return base.slice(0, -'.jsonl.zst'.length);
  return path.basename(filePath, '.jsonl');
}

export function isCodexRolloutFile(fileName: string): boolean {
  if (!fileName.startsWith('rollout-')) return false;
  return fileName.endsWith('.jsonl') || fileName.endsWith('.jsonl.zst');
}

export function isCompressedCodexFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.jsonl.zst');
}

function loadParserState(raw: string | null): CodexParserState {
  if (!raw) return emptyState();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyState();
    const state = emptyState();
    state.sessionId = stringValue(parsed.sessionId);
    state.cwd = stringValue(parsed.cwd);
    state.model = stringValue(parsed.model);
    state.provider = stringValue(parsed.provider);
    state.agent = stringValue(parsed.agent) || 'main';
    state.hasSessionMeta = parsed.hasSessionMeta === true;
    if (isRecord(parsed.lastTotal)) state.lastTotal = readRawUsage(parsed.lastTotal);
    return state;
  } catch {
    return emptyState();
  }
}

function isSubagentSource(payload: Record<string, unknown>): boolean {
  const source = payload.source;
  if (isRecord(source)) {
    if (source.subagent !== undefined && source.subagent !== null) {
      return source.subagent !== false;
    }
    return false;
  }
  if (typeof source === 'string') return source === 'subagent';
  return stringValue(payload.thread_source) === 'subagent';
}

function applySessionMeta(state: CodexParserState, payload: Record<string, unknown>, filePath: string): void {
  if (state.hasSessionMeta) return; // Identity is fixed by the first session_meta line.
  state.hasSessionMeta = true;
  const sessionId = stringValue(payload.session_id).trim();
  const ownId = stringValue(payload.id).trim();
  const subagent = isSubagentSource(payload);
  // Sub-agent rollouts log the *parent* thread as `session_id`; use the
  // rollout's own thread id so ids stay unique per file (ordinals repeat).
  state.sessionId = subagent ? ownId || sessionId || fileUuid(filePath) : sessionId || ownId || fileUuid(filePath);
  const agentRole = stringValue(payload.agent_role).trim();
  state.agent = subagent ? agentRole || 'subagent' : 'main';
  const cwd = stringValue(payload.cwd);
  if (cwd) state.cwd = cwd;
  const provider = stringValue(payload.model_provider);
  if (provider) state.provider = provider;
  const model = stringValue(payload.model);
  if (model) state.model = model;
}

function applyTurnContext(state: CodexParserState, payload: Record<string, unknown>): void {
  const model = stringValue(payload.model).trim();
  if (model) state.model = model;
  const cwd = stringValue(payload.cwd);
  if (cwd) state.cwd = cwd;
  const agentRole = stringValue(payload.agent_role).trim();
  if (agentRole) state.agent = agentRole;
}

function recordQuotaSnapshot(
  quotas: Map<string, QuotaSnapshot>,
  snapshot: QuotaSnapshot | null,
): void {
  if (!snapshot) return;
  const existing = quotas.get(snapshot.id);
  if (!existing || snapshot.updatedAt >= existing.updatedAt) {
    quotas.set(snapshot.id, snapshot);
  }
}

function handleLine(
  line: Buffer,
  state: CodexParserState,
  filePath: string,
  offsetAfter: number,
  fallbackTs: number,
  ctx: SourceContext,
  events: UsageEvent[],
  quotas: Map<string, QuotaSnapshot>,
): void {
  const hasMeta = line.indexOf(SESSION_META_MARKER) !== -1;
  const hasTurn = !hasMeta && line.indexOf(TURN_CONTEXT_MARKER) !== -1;
  const hasTokenCount = !hasMeta && !hasTurn && line.indexOf(TOKEN_COUNT_MARKER) !== -1;
  if (!hasMeta && !hasTurn && !hasTokenCount) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(line.toString('utf8'));
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;
  const payload = isRecord(parsed.payload) ? parsed.payload : null;
  if (!payload) return;
  const type = stringValue(parsed.type);

  if (hasMeta && type === 'session_meta') {
    applySessionMeta(state, payload, filePath);
    return;
  }
  if (hasTurn && type === 'turn_context') {
    applyTurnContext(state, payload);
    return;
  }
  if (!hasTokenCount || type !== 'event_msg' || payload.type !== 'token_count') return;

  const eventTs = parseTimestamp(parsed.timestamp);
  if (payload.rate_limits !== undefined) {
    recordQuotaSnapshot(quotas, parseCodexRateLimits(payload.rate_limits, eventTs ?? fallbackTs));
  }

  const info = isRecord(payload.info) ? payload.info : null;
  if (!info) return;
  const lastUsage = isRecord(info.last_token_usage) ? info.last_token_usage : null;
  const totalUsage = isRecord(info.total_token_usage) ? info.total_token_usage : null;
  const totalRaw = totalUsage ? readRawUsage(totalUsage) : null;
  if (totalRaw && state.lastTotal && isSameUsage(totalRaw, state.lastTotal)) {
    // Duplicate snapshot emitted at turn/compaction boundary without new token consumption.
    return;
  }
  let raw: RawUsage | null = lastUsage ? readRawUsage(lastUsage) : null;
  if (!raw && totalRaw) {
    raw = state.lastTotal ? subtractUsage(totalRaw, state.lastTotal) : totalRaw;
  }
  if (totalRaw) state.lastTotal = totalRaw;
  if (!raw) return;

  const counts = normalizeUsage(raw);
  if (sumTokens(counts) <= 0) return;
  const ts = eventTs;
  if (ts === null) return;

  const ordinal = Number(parsed.ordinal);
  const ordinalKey = Number.isFinite(ordinal) ? String(Math.floor(ordinal)) : `offset${offsetAfter}`;
  const sessionId = state.sessionId || fileUuid(filePath);
  events.push(
    buildUsageEvent(
      {
        id: `codex:${sessionId}:${ordinalKey}`,
        source: 'codex',
        sessionId,
        ts,
        model: state.model || 'unknown',
        provider: state.provider,
        agent: state.agent,
        cwd: state.cwd,
        counts,
      },
      ctx,
    ),
  );
}

function parseLinesFromBuffer(
  data: Buffer,
  onLine: (line: Buffer, nextOffset: number) => void,
): void {
  let cursor = 0;
  while (cursor < data.length) {
    const newline = data.indexOf(0x0a, cursor);
    if (newline === -1) {
      const tail = data.subarray(cursor);
      if (tail.length > 0) onLine(tail, data.length);
      break;
    }
    const line = data.subarray(cursor, newline);
    const nextOffset = newline + 1;
    onLine(line, nextOffset);
    cursor = nextOffset;
  }
}

export async function scanCodexFile(input: FileScanInput): Promise<FileScanResult> {
  const { file, ctx } = input;
  if (isCompressedCodexFile(file.path)) {
    const state = emptyState();
    const events: UsageEvent[] = [];
    const quotas = new Map<string, QuotaSnapshot>();
    const seen = new Set<string>();
    const decompressed = await decompressZstdFile(file.path);
    parseLinesFromBuffer(decompressed.data, (line, nextOffset) => {
      const before = events.length;
      handleLine(line, state, file.path, nextOffset, file.mtimeMs, ctx, events, quotas);
      if (events.length === before) return;
      const event = events[events.length - 1];
      if (!event) return;
      if (seen.has(event.id)) events.pop();
      else seen.add(event.id);
    });
    return {
      events,
      offset: file.size,
      size: file.size,
      mtimeMs: file.mtimeMs,
      more: false,
      ...(quotas.size > 0 ? { quotas: [...quotas.values()] } : {}),
    };
  }

  const state = loadParserState(input.priorParserState);
  const events: UsageEvent[] = [];
  const quotas = new Map<string, QuotaSnapshot>();
  const seen = new Set<string>();
  const read = await readLinesFromOffset(file.path, {
    start: startOffsetFor(file, input.prior),
    maxBytes: input.maxBytes,
    sizeHint: file.size,
    onLine: (line, nextOffset) => {
      const before = events.length;
      handleLine(line, state, file.path, nextOffset, file.mtimeMs, ctx, events, quotas);
      if (events.length === before) return;
      // Cheap per-file dedupe guard for rewritten duplicate lines.
      const event = events[events.length - 1];
      if (!event) return;
      if (seen.has(event.id)) events.pop();
      else seen.add(event.id);
    },
  });
  return {
    events,
    offset: read.nextOffset,
    size: file.size,
    mtimeMs: file.mtimeMs,
    more: read.more,
    parserState: JSON.stringify(state),
    ...(quotas.size > 0 ? { quotas: [...quotas.values()] } : {}),
  };
}

function canonicalKey(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

async function locateLatestStateDb(codexRoot: string): Promise<string | null> {
  let entries;
  try {
    entries = await fs.readdir(codexRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  let bestVersion = -1;
  let bestPath: string | null = null;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = STATE_DB_PATTERN.exec(entry.name);
    if (!match || !match[1]) continue;
    const ver = Number.parseInt(match[1], 10);
    if (Number.isFinite(ver) && ver > bestVersion) {
      bestVersion = ver;
      bestPath = path.join(codexRoot, entry.name);
    }
  }
  return bestPath;
}

function resolveRolloutOnDisk(rawRolloutPath: string, codexRoot: string): string | null {
  const candidates = [rawRolloutPath];
  if (rawRolloutPath.endsWith('.jsonl')) {
    candidates.push(`${rawRolloutPath}.zst`);
  }
  const base = path.basename(rawRolloutPath);
  const archivedPath = path.join(codexRoot, 'archived_sessions', base);
  candidates.push(archivedPath);
  if (base.endsWith('.jsonl')) {
    candidates.push(`${archivedPath}.zst`);
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function queryStateDbRolloutPaths(stateDbPath: string, codexRoot: string, cutoffMs: number): string[] | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(stateDbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 500;');
      db.exec('PRAGMA query_only = ON;');
    } catch {
      // Best-effort read-only pragmas.
    }
    const hasThreads = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'threads' LIMIT 1")
      .get() as { ok?: unknown } | undefined;
    if (!hasThreads?.ok) return null;

    const cutoffSec = Math.floor(Math.max(0, cutoffMs) / 1_000);
    const rows = db
      .prepare(
        `SELECT rollout_path FROM threads
         WHERE tokens_used > 0
           AND rollout_path IS NOT NULL
           AND rollout_path != ''
           AND (
             (updated_at_ms IS NOT NULL AND updated_at_ms >= ?)
             OR (updated_at_ms IS NULL AND updated_at >= ?)
           )`,
      )
      .all(Math.max(0, Math.floor(cutoffMs)), cutoffSec) as Array<{ rollout_path?: unknown }>;

    const paths: string[] = [];
    for (const row of rows) {
      if (typeof row.rollout_path !== 'string' || row.rollout_path.length === 0) continue;
      const resolved = resolveRolloutOnDisk(row.rollout_path, codexRoot);
      if (resolved) paths.push(resolved);
    }
    return paths;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

async function walkCodexDir(
  rootDir: string,
  minCalendarDate: string | null,
  addCandidate: (filePath: string) => Promise<void>,
): Promise<void> {
  const stack: Array<{ dir: string; depth: number; year?: string; month?: string }> = [{ dir: rootDir, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries;
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth >= 8) continue;
        // When `state_*.sqlite` already covers historical threads with tokens,
        // prune `YYYY/MM/DD` date folders strictly older than the scan window
        // so tens of thousands of historical 0-token `.jsonl.zst` files are skipped.
        if (minCalendarDate !== null) {
          if (current.depth === 0 && YEAR_DIR_RE.test(entry.name)) {
            if (`${entry.name}-12-31` < minCalendarDate) continue;
            stack.push({ dir: fullPath, depth: 1, year: entry.name });
            continue;
          }
          if (current.depth === 1 && current.year && TWO_DIGIT_DIR_RE.test(entry.name)) {
            if (`${current.year}-${entry.name}-31` < minCalendarDate) continue;
            stack.push({ dir: fullPath, depth: 2, year: current.year, month: entry.name });
            continue;
          }
          if (current.depth === 2 && current.year && current.month && TWO_DIGIT_DIR_RE.test(entry.name)) {
            if (`${current.year}-${current.month}-${entry.name}` < minCalendarDate) continue;
          }
        }
        stack.push({ dir: fullPath, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || !isCodexRolloutFile(entry.name)) continue;
      await addCandidate(fullPath);
    }
  }
}

/**
 * Discovers Codex `.jsonl` and `.jsonl.zst` rollout logs across `sessions/` and
 * `archived_sessions/`, using `state_*.sqlite` when present to skip zero-token
 * historical files while still catching brand-new live rollouts.
 */
export async function discoverCodexFiles(codexRoot: string, cutoffMs: number): Promise<DiscoveredFile[]> {
  const discovered = new Map<string, DiscoveredFile>();
  const addCandidate = async (filePath: string): Promise<void> => {
    const key = canonicalKey(filePath);
    if (discovered.has(key)) return;
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return;
      discovered.set(key, { path: filePath, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
    } catch {
      // File disappeared or was compressed mid-scan.
    }
  };

  const stateDbPath = await locateLatestStateDb(codexRoot);
  const indexedPaths = stateDbPath ? queryStateDbRolloutPaths(stateDbPath, codexRoot, cutoffMs) : null;
  if (indexedPaths !== null) {
    for (const filePath of indexedPaths) {
      await addCandidate(filePath);
    }
  }

  // Pad by 2 days for timezone boundaries; only prune date directories when the SQLite index succeeded.
  const minCalendarDate =
    indexedPaths !== null && cutoffMs > 0
      ? new Date(Math.max(0, cutoffMs - 2 * 86_400_000)).toISOString().slice(0, 10)
      : null;

  const sessionsDir = path.join(codexRoot, 'sessions');
  if (existsSync(sessionsDir)) {
    await walkCodexDir(sessionsDir, minCalendarDate, addCandidate);
  }
  const archivedDir = path.join(codexRoot, 'archived_sessions');
  if (existsSync(archivedDir)) {
    await walkCodexDir(archivedDir, null, addCandidate);
  }

  const out = [...discovered.values()];
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

/**
 * Reads the most recent uncompressed Codex rollout files backwards to seed the
 * latest `rate_limits` snapshot when a user's `file_state` is already at EOF.
 */
export async function bootstrapCodexQuotas(codexRoot: string, maxFiles = 3): Promise<QuotaSnapshot[]> {
  const sessionsDir = path.join(codexRoot, 'sessions');
  if (!existsSync(sessionsDir)) return [];
  const recentCutoff = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const candidates: Array<{ path: string; mtimeMs: number }> = [];
  await walkCodexDir(sessionsDir, recentCutoff, async (filePath) => {
    if (!filePath.endsWith('.jsonl')) return;
    try {
      const stat = await fs.stat(filePath);
      if (stat.isFile()) candidates.push({ path: filePath, mtimeMs: Math.floor(stat.mtimeMs) });
    } catch {
      // Ignore vanishing files.
    }
  });
  if (candidates.length === 0) return [];
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const quotas = new Map<string, QuotaSnapshot>();
  for (const candidate of candidates.slice(0, Math.max(1, maxFiles))) {
    let text: string;
    try {
      text = await fs.readFile(candidate.path, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const rawLine = lines[i];
      if (!rawLine || !rawLine.includes('"rate_limits"')) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawLine);
      } catch {
        continue;
      }
      if (!isRecord(parsed) || parsed.type !== 'event_msg') continue;
      const payload = isRecord(parsed.payload) ? parsed.payload : null;
      if (!payload || payload.type !== 'token_count' || payload.rate_limits === undefined) continue;
      const ts = parseTimestamp(parsed.timestamp) ?? candidate.mtimeMs;
      recordQuotaSnapshot(quotas, parseCodexRateLimits(payload.rate_limits, ts));
      break;
    }
  }
  return [...quotas.values()];
}

export const codexSource: JsonlSourceSpec = {
  id: 'codex',
  mode: 'append',
  watchDir: (root) => path.join(root, 'sessions'),
  match: isCodexRolloutFile,
  parseFile: scanCodexFile,
};
