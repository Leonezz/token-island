// @ts-check
// Shared with the zero-dependency `tokenisland doctor` command. Only inspect
// known log locations, never account registries, credentials or a whole profile.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

/**
 * Keep the candidates even if Orca isn't installed yet. The running collector
 * rechecks them on each pass, including accounts added after startup.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} env
 */
export function orcaDataDirs(home, env) {
  const override = env.ORCA_USER_DATA_PATH?.trim();
  if (override && isAbsolute(override)) return [override];
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const appData = env.APPDATA?.trim();
  return [
    join(home, 'Library', 'Application Support', 'orca'),
    join(home, 'Library', 'Application Support', 'Orca'),
    join(xdg && isAbsolute(xdg) ? xdg : join(home, '.config'), 'orca'),
    join(home, '.local', 'share', 'orca'), // headless and WSL hosts
    join(appData && isAbsolute(appData) ? appData : join(home, 'AppData', 'Roaming'), 'orca'),
  ];
}

/**
 * Keep the first spelling, so a link to an already tracked history doesn't
 * create a second set of offsets or change the path reported by the collector.
 * @param {readonly string[]} paths
 * @param {boolean} [files]
 */
function existingLogPaths(paths, files = false) {
  const seen = new Set();
  return paths.filter((candidate) => {
    try {
      const stat = statSync(candidate, { bigint: true, throwIfNoEntry: false });
      if (!stat || !(files ? stat.isFile() : stat.isDirectory())) return false;
      const key = `${stat.dev}:${stat.ino}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    } catch {
      return false;
    }
  });
}

/** @param {string} parent */
function children(parent) {
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => join(parent, entry.name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * @param {string} home
 * @param {import('node:fs').Dirent[]} entries
 * @returns {string | null}
 */
export function latestCodexStateDb(home, entries) {
  let bestVersion = -1;
  let bestPath = null;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = /^state_(\d+)\.sqlite$/.exec(entry.name);
    if (!match) continue;
    const version = Number(match[1]);
    if (Number.isFinite(version) && version > bestVersion) {
      bestVersion = version;
      bestPath = join(home, entry.name);
    }
  }
  return bestPath;
}

/**
 * Add Orca's histories to the native paths, keeping the native path when
 * accounts share a store. Never descend into arbitrary data directories.
 * @param {string} source
 * @param {readonly string[]} dirs
 * @param {readonly string[]} [nativePaths]
 * @returns {string[]}
 */
export function orcaLogPaths(source, dirs, nativePaths = []) {
  const paths = [...nativePaths];
  for (const dir of existingLogPaths(dirs)) {
    switch (source) {
      case 'codex': {
        const runtime = join(dir, 'codex-runtime-home');
        const homes = [
          join(runtime, 'home'),
          join(runtime, 'active', 'host', 'home'),
          ...children(join(dir, 'codex-accounts')).map((account) => join(account, 'home')),
        ];
        for (const home of homes) {
          paths.push(join(home, 'sessions'), join(home, 'archived_sessions'));
        }
        break;
      }
      case 'claude':
        for (const profile of children(join(dir, 'claude-profiles'))) {
          paths.push(join(profile, 'home', 'projects'), join(profile, 'home', 'transcripts'));
        }
        break;
      case 'opencode':
        for (const account of children(join(dir, 'managed-data-accounts', 'opencode'))) {
          paths.push(join(account, 'data', 'opencode', 'opencode.db'));
        }
        break;
      case 'antigravity':
        paths.push(
          join(dir, 'antigravity-agy-chat', 'antigravity-acp'),
          join(dir, 'antigravity-chat', 'antigravity-acp'),
        );
        for (const profile of children(join(dir, 'antigravity-profiles'))) {
          paths.push(join(profile, 'antigravity-cli'));
        }
        for (const slot of children(join(dir, 'agy-sessions'))) paths.push(slot);
        break;
    }
  }
  const existing = existingLogPaths(paths, source === 'opencode');
  if (source === 'codex') {
    // Homes without a distinct history directory can still index rollouts
    // elsewhere. Keep one watch path for each such index.
    const remaining = new Set(paths.map((dir) => dirname(dir)));
    for (const dir of existing) remaining.delete(dirname(dir));
    const indexes = [];
    for (const home of existingLogPaths([...remaining])) {
      try {
        const index = latestCodexStateDb(home, readdirSync(home, { withFileTypes: true }));
        if (index) indexes.push(index);
      } catch {
        // The account may have disappeared during discovery.
      }
    }
    return existing.concat(existingLogPaths(indexes, true));
  }
  if (source !== 'antigravity') return existing;
  return existing.filter((root) => existsSync(join(root, 'conversations')) || existsSync(join(root, 'brain')));
}
