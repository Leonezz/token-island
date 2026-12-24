/** Registry for the five supported agent log sources. */

import path from 'node:path';
import type { CollectorPaths, LoadedConfig } from '../config.js';
import {
  discoverAntigravityFiles,
  resolveAntigravityRoots,
  scanAntigravityDbFile,
  scanAntigravityTranscriptFile,
} from './antigravity.js';
import { claudeSource } from './claude.js';
import { bootstrapCodexQuotas, codexSource, discoverCodexFiles, isCompressedCodexFile } from './codex.js';
import { dshSource } from './dsh.js';
import { scanOpencodeDatabase } from './opencode.js';
import { orcaLogPaths } from './log-paths.mjs';
import type { CollectorSourceId, DatabaseParser, JsonlSourceSpec } from './types.js';

export {
  bootstrapCodexQuotas,
  discoverAntigravityFiles,
  discoverCodexFiles,
  isCompressedCodexFile,
  resolveAntigravityRoots,
  scanAntigravityDbFile,
  scanAntigravityTranscriptFile,
};

export const JSONL_SOURCES: JsonlSourceSpec[] = [claudeSource, codexSource, dshSource];

const JSONL_BY_ID = new Map<CollectorSourceId, JsonlSourceSpec>(
  JSONL_SOURCES.map((spec) => [spec.id, spec]),
);

export function jsonlSource(id: CollectorSourceId): JsonlSourceSpec | undefined {
  return JSONL_BY_ID.get(id);
}

export const opencodeDatabaseParser: DatabaseParser = scanOpencodeDatabase;

export interface SourceTarget {
  id: CollectorSourceId;
  /** Configured root, e.g. `/Users/me/.claude`. */
  root: string;
  /** Directory walked (`claude`/`codex`/`dsh`/`antigravity`) or database file (`opencode`). */
  watchPath: string;
}

export function sourceTargets(paths: CollectorPaths): SourceTarget[] {
  return [
    { id: 'claude', root: paths.claude, watchPath: path.join(paths.claude, 'projects') },
    { id: 'codex', root: paths.codex, watchPath: path.join(paths.codex, 'sessions') },
    { id: 'opencode', root: paths.opencode, watchPath: path.join(paths.opencode, 'opencode.db') },
    { id: 'dsh', root: paths.dsh, watchPath: path.join(paths.dsh, 'sessions') },
    { id: 'antigravity', root: paths.antigravity, watchPath: paths.antigravity },
  ];
}

/** Resolve active histories on each pass. A user-supplied path pins just that source. */
export function sourceLogPaths(config: LoadedConfig, source: CollectorSourceId): string[] {
  if (!config.sources[source]) return [];
  const root = config.paths[source];
  const override = config.raw.paths?.[source];
  const explicit = typeof override === 'string' && override.trim().length > 0;
  if (source === 'antigravity') {
    return resolveAntigravityRoots(root, explicit, config.orcaDataDirs);
  }
  const native = [jsonlSource(source)?.watchDir(root) ?? path.join(root, 'opencode.db')];
  if (source === 'codex') native.push(path.join(root, 'archived_sessions'));
  return orcaLogPaths(source, explicit || source === 'dsh' ? [] : config.orcaDataDirs, native);
}
