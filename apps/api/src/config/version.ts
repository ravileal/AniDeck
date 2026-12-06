import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Reported by `GET /health` and `GET /config` when package.json cannot be read. */
export const FALLBACK_VERSION = '0.0.0';

const versionFrom = (candidate: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
    if (parsed !== null && typeof parsed === 'object' && 'version' in parsed) {
      const { version } = parsed as { version?: unknown };
      if (typeof version === 'string' && version.length > 0) return version;
    }
    return null;
  } catch {
    return null;
  }
};

/**
 * Reads the api version for `GET /health` and `GET /config`.
 *
 * Preference order:
 * 1. `APP_VERSION` env (baked into the image at build time).
 * 2. the nearest `package.json` (source layout: `../../package.json`).
 * 3. the dist layout (`../../../../../package.json` reaches `apps/api/package.json` when the code
 *    runs from `apps/api/dist/apps/api/src/config/`).
 */
export const readApiVersion = (): string => {
  const fromEnv = process.env.APP_VERSION?.trim();
  if (fromEnv) return fromEnv;

  const candidates = [
    '../../package.json',
    '../../../../../package.json',
    '../../../../../../package.json',
  ];

  for (const relative of candidates) {
    const version = versionFrom(fileURLToPath(new URL(relative, import.meta.url)));
    if (version) return version;
  }

  return FALLBACK_VERSION;
};
