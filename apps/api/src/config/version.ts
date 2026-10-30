import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Reported by `GET /health` and `GET /config` when package.json cannot be read. */
export const FALLBACK_VERSION = '0.0.0';

/**
 * Reads `version` from this package's `package.json`.
 *
 * The relative hop is the same from source (`src/config/version.ts`) and from the built file
 * (`dist/config/version.js`), so the dev server, the tests and the container all report the same
 * value without an extra environment variable.
 */
export const readApiVersion = (): string => {
  try {
    const packageJsonPath = fileURLToPath(new URL('../../package.json', import.meta.url));
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    if (parsed !== null && typeof parsed === 'object' && 'version' in parsed) {
      const { version } = parsed as { version?: unknown };
      if (typeof version === 'string' && version.length > 0) return version;
    }
    return FALLBACK_VERSION;
  } catch {
    return FALLBACK_VERSION;
  }
};
