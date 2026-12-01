/** Environment shape accepted by `loadConfig` (a subset of `process.env`). */
export type ConfigEnv = Readonly<Record<string, string | undefined>>;

/** Reads a variable, treating an empty/whitespace-only value as "unset" (compose `${VAR:-}`). */
export const readText = (env: ConfigEnv, key: string, fallback: string): string => {
  const raw = env[key];
  if (raw === undefined) return fallback;
  const value = raw.trim();
  return value === '' ? fallback : value;
};

/** Absolute `http(s)` URL — the only shape a service address may take (T36 uses it for the player). */
export const isHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Appends the shared "must be an absolute http(s) URL" problem when `value` is not one. The
 * message names the variable, so every caller reports the same sentence `loadConfig` always did.
 */
export const assertHttpUrl = (value: string, problems: string[], key: string): void => {
  if (isHttpUrl(value)) return;
  problems.push(`${key} must be an absolute http(s) URL (got "${value}")`);
};

/**
 * One `CORS_ORIGINS` entry as a normalized origin, or `null` when it is not one.
 *
 * Only an origin is accepted — scheme, host and optional port, no path, query or fragment. A
 * browser sends `Origin: scheme://host[:port]` and nothing else, so an entry with a trailing `/path`
 * would never match and would silently allow nobody; failing at boot is cheaper to find.
 * Normalization goes through `URL.origin`, which lowercases the host, drops a trailing slash and
 * keeps the port exactly as written.
 */
const parseCorsOrigin = (value: string): string | null => {
  if (value === '' || value === '*' || !isHttpUrl(value)) return null;
  const parsed = new URL(value);
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null;
  if (parsed.hostname === '') return null;
  return parsed.origin;
};

/**
 * `CORS_ORIGINS` → normalized, de-duplicated origin list.
 *
 * An unset/empty value and the single token `*` both mean "echo any origin" (`[]`, see
 * `common/cors.ts`); `*` is accepted because operators reach for it, but it is never emitted as a
 * literal header — the caller's origin is echoed instead.
 */
export const readCorsOrigins = (env: ConfigEnv, problems: string[]): readonly string[] => {
  const raw = readText(env, 'CORS_ORIGINS', '');
  if (raw === '' || raw === '*') return Object.freeze([]);

  const origins: string[] = [];
  for (const chunk of raw.split(',')) {
    const entry = chunk.trim();
    if (entry === '') continue;
    const origin = parseCorsOrigin(entry);
    if (origin === null) {
      problems.push(
        `CORS_ORIGINS entries must be origins like "http://192.168.1.12:8498" (got "${entry}")`,
      );
      continue;
    }
    if (!origins.includes(origin)) origins.push(origin);
  }
  return Object.freeze(origins);
};

/** One integer variable: its name, the default and the inclusive range it must sit in. */
export interface IntegerSpec {
  key: string;
  fallback: number;
  min: number;
  max: number;
}

/**
 * Non-negative integer coerced from the env. An empty value is "unset" (compose `${VAR:-}`);
 * anything else must be plain digits inside the inclusive range, or it is reported and the
 * default kept so every malformed variable is listed in one `ConfigError`.
 */
export const readInteger = (env: ConfigEnv, problems: string[], spec: IntegerSpec): number => {
  const raw = readText(env, spec.key, String(spec.fallback));
  if (!/^\d+$/.test(raw)) {
    problems.push(
      `${spec.key} must be an integer between ${spec.min} and ${spec.max} (got "${raw}")`,
    );
    return spec.fallback;
  }
  const parsed = Number(raw);
  if (parsed < spec.min || parsed > spec.max) {
    problems.push(
      `${spec.key} must be an integer between ${spec.min} and ${spec.max} (got "${raw}")`,
    );
    return spec.fallback;
  }
  return parsed;
};
