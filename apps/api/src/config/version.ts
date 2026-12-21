import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ConfigEnv } from './env.js';

/** Last resort when neither the build arg nor a package manifest carries a version. */
export const FALLBACK_VERSION = '0.0.0';

/** Plain semver (`X.Y.Z`, optional prerelease/build metadata), the canonical wire shape. */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export type VersionSource = 'APP_VERSION' | 'package.json' | 'fallback';

export interface VersionResolution {
  /** Canonical version (no leading `v`), exposed by `GET /health` and `GET /config`. */
  readonly version: string;
  /** Where the version came from, for diagnostics/tests. */
  readonly source: VersionSource;
  /** Set when `APP_VERSION` was present but not a valid semantic version. */
  readonly problem?: string;
}

/**
 * Normalizes a build/tag/package version to the canonical semver shape.
 *
 * Release tags and image tags use a leading `v` (`v1.12.4`, `v1.12.0-beta.2`), while the release
 * input and `/health` use plain semver (`1.12.4`). Accepting both here keeps `APP_VERSION=v1.12.4`
 * from a tag and `APP_VERSION=1.12.4` from a pipeline input indistinguishable on the wire.
 */
export const normalizeVersion = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const candidate = trimmed.startsWith('v') ? trimmed.slice(1) : trimmed;
  return SEMVER.test(candidate) ? candidate : null;
};

const versionFrom = (candidate: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
    if (parsed !== null && typeof parsed === 'object' && 'version' in parsed) {
      const { version } = parsed as { version?: unknown };
      if (typeof version === 'string' && version.trim().length > 0) return version;
    }
    return null;
  } catch {
    return null;
  }
};

/**
 * Reads the version from the nearest `package.json`:
 * - source layout: `../../package.json` is `apps/api/package.json`;
 * - dist layout: `../../../../../package.json` reaches `/app/apps/api/package.json` when the code
 *   runs from `apps/api/dist/apps/api/src/config/`;
 * - repo-root fallback: `../../../../../../package.json`.
 */
const packageVersion = (): string | null => {
  const candidates = [
    '../../package.json',
    '../../../../../package.json',
    '../../../../../../package.json',
  ];
  for (const relative of candidates) {
    const raw = versionFrom(fileURLToPath(new URL(relative, import.meta.url)));
    if (raw === null) continue;
    const normalized = normalizeVersion(raw);
    if (normalized !== null) return normalized;
  }
  return null;
};

/**
 * Resolves the api version for `GET /health` and `GET /config`.
 *
 * Preference order:
 * 1. `APP_VERSION` env — the release/build arg baked into the image (also mirrored by the OCI
 *    `org.opencontainers.image.version` label in the Dockerfile). A non-empty value must be a
 *    semantic version; an invalid one is reported as a boot problem instead of silently keeping a
 *    stale version.
 * 2. `package.json` version (dev/source runs or an image built without the arg).
 * 3. `FALLBACK_VERSION` only when no manifest can be read at all.
 */
export const resolveApiVersion = (env: ConfigEnv = process.env): VersionResolution => {
  const raw = env.APP_VERSION;
  if (raw !== undefined && raw.trim() !== '') {
    const normalized = normalizeVersion(raw);
    if (normalized !== null) return { version: normalized, source: 'APP_VERSION' };
    const fallback = packageVersion();
    return {
      version: fallback ?? FALLBACK_VERSION,
      source: fallback === null ? 'fallback' : 'package.json',
      problem: `APP_VERSION must be a semantic version like 1.2.3 or v1.2.3 (got "${raw.trim()}")`,
    };
  }

  const fromPackage = packageVersion();
  if (fromPackage !== null) return { version: fromPackage, source: 'package.json' };
  return { version: FALLBACK_VERSION, source: 'fallback' };
};

/** Convenience reader: the canonical version string for `GET /health` and `GET /config`. */
export const readApiVersion = (env: ConfigEnv = process.env): string =>
  resolveApiVersion(env).version;
