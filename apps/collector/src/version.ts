import { readFileSync } from 'node:fs';

declare const __TOKEN_ISLAND_BUNDLED_VERSION__: string | undefined;

/** Package version, read from bundled define or `apps/collector/package.json` with a hardcoded fallback. */
function readVersion(): string {
  if (typeof __TOKEN_ISLAND_BUNDLED_VERSION__ === 'string' && __TOKEN_ISLAND_BUNDLED_VERSION__.length > 0) {
    return __TOKEN_ISLAND_BUNDLED_VERSION__;
  }
  try {
    const url = new URL('../package.json', import.meta.url);
    const parsed = JSON.parse(readFileSync(url, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) return parsed.version;
  } catch {
    // Fall through to the static fallback: the collector must always start.
  }
  return '0.5.10';
}

export const VERSION: string = readVersion();
