/** Helpers shared by the normalizing source parsers. */

import fs from 'node:fs';
import path from 'node:path';
import { dateKey, estimateCostUsd, localHour } from '@token-island/core';
import type { SourceId, UsageEvent } from '@token-island/core';
import type { DiscoveredFile, SourceContext, StoredFileState } from './types.js';

export interface CountsInput {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

export interface BuildEventInput {
  id: string;
  source: SourceId;
  sessionId: string;
  messageId?: string;
  ts: number;
  model: string;
  provider?: string;
  agent?: string;
  cwd?: string;
  counts: CountsInput;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Token counters are non-negative integers; anything else becomes 0. */
export function nonNegativeInt(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.floor(parsed);
}

export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Epoch-ms from a number or an ISO-8601 string; null when unparseable. */
export function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function sumTokens(counts: CountsInput): number {
  return (
    nonNegativeInt(counts.inputTokens) +
    nonNegativeInt(counts.outputTokens) +
    nonNegativeInt(counts.cacheReadTokens) +
    nonNegativeInt(counts.cacheWriteTokens)
  );
}

const MAX_PROJECT_CACHE_SIZE = 2048;
const projectCache = new Map<string, string>();

/**
 * Normalizes a Git remote URL (SSH SCP, ssh://, https://) into a lowercase
 * canonical `owner/repo` slug (or `group/subgroup/repo`). Returns null if
 * the URL cannot be parsed.
 */
export function parseGitRemoteSlug(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) return null;

  let repoPath = '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      repoPath = parsed.pathname;
    } catch {
      return null;
    }
  } else {
    // SCP-like syntax: git@github.com:Owner/Repo.git
    const scpMatch = /^[^@\s/]+@[^:\s/]+:(.+)$/.exec(trimmed);
    if (!scpMatch) return null;
    repoPath = scpMatch[1] ?? '';
  }

  const cleaned = repoPath
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');

  if (cleaned.length === 0 || !cleaned.includes('/')) return null;
  return cleaned.toLowerCase();
}

/** Extracts `remote.origin.url` (or first remote URL) from a `.git/config` text. */
function extractRemoteUrlFromGitConfig(configText: string): string | null {
  let currentRemote: string | null = null;
  let originUrl: string | null = null;
  let firstRemoteUrl: string | null = null;

  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#') || line.startsWith(';')) continue;

    if (line.startsWith('[')) {
      const remoteMatch = /^\[remote\s+"([^"]+)"\]/i.exec(line);
      currentRemote = remoteMatch ? (remoteMatch[1] ?? null) : null;
      continue;
    }

    if (currentRemote !== null) {
      const urlMatch = /^url\s*=\s*(.+)$/i.exec(line);
      if (urlMatch && urlMatch[1]) {
        const url = urlMatch[1].trim();
        if (currentRemote === 'origin') {
          originUrl = url;
          break;
        }
        if (firstRemoteUrl === null) {
          firstRemoteUrl = url;
        }
      }
    }
  }

  return originUrl ?? firstRemoteUrl;
}

/** Resolves the `.git/config` path for a directory, supporting worktrees and nested subdirs. */
function findGitConfigPath(startDir: string): string | null {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 16; depth += 1) {
    const dotGit = path.join(dir, '.git');
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        const cfg = path.join(dotGit, 'config');
        if (fs.existsSync(cfg)) return cfg;
      } else if (stat.isFile()) {
        const pointer = fs.readFileSync(dotGit, 'utf8');
        const match = /^gitdir:\s*(.+)$/im.exec(pointer);
        if (match && match[1]) {
          const worktreeGitDir = path.resolve(dir, match[1].trim());
          const commonDirFile = path.join(worktreeGitDir, 'commondir');
          if (fs.existsSync(commonDirFile)) {
            const relCommon = fs.readFileSync(commonDirFile, 'utf8').trim();
            if (relCommon.length > 0) {
              const commonCfg = path.join(path.resolve(worktreeGitDir, relCommon), 'config');
              if (fs.existsSync(commonCfg)) return commonCfg;
            }
          }
          const localCfg = path.join(worktreeGitDir, 'config');
          if (fs.existsSync(localCfg)) return localCfg;
        }
      }
    } catch {
      // `.git` does not exist or is unreadable at this level; continue walking up.
    }

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Clears the in-memory `cwd -> project` cache (used by tests). */
export function clearProjectCache(): void {
  projectCache.clear();
}

/**
 * Project label: prefers the canonical `owner/repo` slug from the nearest
 * `.git/config` remote URL (supporting git worktrees and nested subdirectories),
 * falling back to the directory basename (or `unknown` when absent).
 */
export function projectFromCwd(cwd: string): string {
  const trimmed = cwd.trim();
  if (trimmed.length === 0) return 'unknown';

  const cached = projectCache.get(trimmed);
  if (cached !== undefined) return cached;

  let resolved: string | null = null;
  if (path.isAbsolute(trimmed)) {
    const cfgPath = findGitConfigPath(trimmed);
    if (cfgPath) {
      try {
        const remoteUrl = extractRemoteUrlFromGitConfig(fs.readFileSync(cfgPath, 'utf8'));
        if (remoteUrl) {
          resolved = parseGitRemoteSlug(remoteUrl);
        }
      } catch {
        // Ignore unreadable git config and fall back to basename.
      }
    }
  }

  if (!resolved) {
    const base = path.basename(trimmed);
    resolved = base.length > 0 && base !== '.' ? base : 'unknown';
  }

  if (projectCache.size >= MAX_PROJECT_CACHE_SIZE) {
    projectCache.clear();
  }
  projectCache.set(trimmed, resolved);
  return resolved;
}

/**
 * Builds a fully normalized `UsageEvent`: local date/hour, computed total and
 * estimated cost from the shared core pricing table + user overrides.
 */
export function buildUsageEvent(input: BuildEventInput, ctx: SourceContext): UsageEvent {
  const inputTokens = nonNegativeInt(input.counts.inputTokens);
  const outputTokens = nonNegativeInt(input.counts.outputTokens);
  const cacheReadTokens = nonNegativeInt(input.counts.cacheReadTokens);
  const cacheWriteTokens = nonNegativeInt(input.counts.cacheWriteTokens);
  const reasoningTokens = nonNegativeInt(input.counts.reasoningTokens);
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const cwd = stringValue(input.cwd).trim();
  const model = input.model.length > 0 ? input.model : 'unknown';
  const provider = input.provider ?? '';
  const costUsd = estimateCostUsd(
    { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
    model,
    provider,
    ctx.prices,
  );
  return {
    id: input.id,
    source: input.source,
    sessionId: input.sessionId,
    messageId: input.messageId ?? '',
    ts: input.ts,
    date: dateKey(input.ts, ctx.timezone),
    hour: localHour(input.ts, ctx.timezone),
    model,
    provider,
    agent: input.agent && input.agent.length > 0 ? input.agent : 'main',
    project: projectFromCwd(cwd),
    cwd,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens,
    costUsd,
  };
}

/** Byte offset to resume reading from, resetting to 0 if the file shrank. */
export function startOffsetFor(file: DiscoveredFile, prior: StoredFileState | null): number {
  if (!prior) return 0;
  if (file.size < prior.offset) return 0;
  return Math.max(0, prior.offset);
}
