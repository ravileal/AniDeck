import { DEFAULT_DB_PATH } from '../db/config.js';
import { readApiVersion } from './version.js';

/**
 * Typed runtime configuration (task T1.3).
 *
 * One source of truth for the env table in docs/contracts.md §Runtime configuration: defaults are
 * applied here, numbers are coerced, and a malformed value fails fast with every problem listed at
 * once. The result is a frozen plain object — no `@nestjs/config`, no string keys leaking into the
 * feature code, no secret in the shape that `GET /config` returns.
 */

export type ImportMode = 'copy' | 'hardlink' | 'auto';
export const IMPORT_MODES: readonly ImportMode[] = ['copy', 'hardlink', 'auto'];

/** pino-style level names; the logger is wired in a later phase but the value is validated now. */
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** Defaults from docs/contracts.md; the api is the only consumer of the ones it needs today. */
export const CONFIG_DEFAULTS = Object.freeze({
  apiPort: 8481,
  apiHost: '0.0.0.0',
  dbPath: DEFAULT_DB_PATH,
  hubUrl: 'http://127.0.0.1:8095',
  transmissionUrl: 'http://127.0.0.1:9091/transmission/rpc',
  hubSubscriberSecret: '',
  libraryPath: './data/animes',
  downloadsPath: './data/downloads',
  webDist: '../web/dist',
  importMode: 'copy' as ImportMode,
  /** `ANIME_INPLACE=1` (the anime-stack default) downloads straight into the library folder. */
  inPlace: true,
  logLevel: 'info' as LogLevel,
  torrentWatchdog: true,
  torrentWatchdogMinAgeSeconds: 180,
  torrentWatchdogStrikes: 2,
  torrentWatchdogMaxSwaps: 2,
  torrentWatchdogProbeTimeoutMs: 20_000,
  /** T36: the liveplay player is opt-in per stack; `PLAYER_ENABLED=0` answers 503 on every playback. */
  playerEnabled: false,
  /** Public player origin the web embeds; empty means "the bundle has to know it" (VITE_PLAYER_URL). */
  playerUrl: '',
  /** In-stack address the api itself calls (compose service name, never the ingress). */
  playerInternalUrl: 'http://player:8080',
  /** `X-Player-Token`; empty means the player is running without a token (standalone mode). */
  playerToken: '',
  /** In-stack translator address (`POST /cues`); the synopsis translation reuses it (T41). */
  translatorUrl: 'http://translator:8080',
  /**
   * `CORS_ORIGINS`, comma separated. Empty (or `*`) means "echo any origin": the player lives on
   * another origin and the api authenticates it with `X-Player-Token`, never with a cookie, so the
   * safe default is the one that cannot break the TV on a new LAN address (see `common/cors.ts`).
   */
  corsOrigins: Object.freeze([]) as readonly string[],
});

export interface AppConfig {
  readonly apiPort: number;
  readonly apiHost: string;
  readonly dbPath: string;
  /** HMAC verification is disabled while this is empty (contracts §Runtime configuration). */
  readonly hubSubscriberSecret: string;
  readonly hubUrl: string;
  /** Transmission RPC endpoint the pack-file selection reads (T9.20). */
  readonly transmissionUrl: string;
  readonly libraryPath: string;
  readonly downloadsPath: string;
  /** Directory the api serves at `/` — the built web bundle, single ingress. */
  readonly webDist: string;
  readonly importMode: ImportMode;
  /**
   * `ANIME_INPLACE` — on (default) the torrent is downloaded into `<LIBRARY_PATH>/<Series>/` and the
   * import only records the file where it already is (no copy, no rename). `ANIME_INPLACE=0` keeps
   * the classic flow: download under `DOWNLOADS_PATH`, then copy/hardlink into the library.
   */
  readonly inPlace: boolean;
  readonly logLevel: LogLevel;
  /** `TORRENT_WATCHDOG=0` disables the probe/swap loop entirely (T28.3). */
  readonly torrentWatchdog: boolean;
  /** A queue row younger than this is never judged (a torrent needs time to find peers). */
  readonly torrentWatchdogMinAgeSeconds: number;
  /** Consecutive bad verdicts before a swap. */
  readonly torrentWatchdogStrikes: number;
  /** Swaps allowed per chain; past it the row fails with `no_healthy_peers`. */
  readonly torrentWatchdogMaxSwaps: number;
  /** Budget of one synchronous `POST /run` call to the hub. */
  readonly torrentWatchdogProbeTimeoutMs: number;
  /** T36: whether the playback routes answer at all (`PLAYER_ENABLED=1` on a stack with a player). */
  readonly playerEnabled: boolean;
  /** Public player origin (`PLAYER_URL`), handed to the web with every playback answer. */
  readonly playerUrl: string;
  /** In-stack player address (`PLAYER_INTERNAL_URL`) the api calls. */
  readonly playerInternalUrl: string;
  /** `PLAYER_TOKEN`, sent as `X-Player-Token`; empty when the player runs without one. */
  readonly playerToken: string;
  /** In-stack translator address (`TRANSLATOR_URL`) the synopsis translation calls (T41). */
  readonly translatorUrl: string;
  /**
   * `CORS_ORIGINS` as normalized origins (`scheme://host[:port]`, no path, no trailing slash).
   * Empty means "reflect any origin" — the browser-facing default documented in `common/cors.ts`.
   */
  readonly corsOrigins: readonly string[];
  /** Derived from `apps/api/package.json`; never an environment variable. */
  readonly version: string;
}

/** Environment shape accepted by `loadConfig` (a subset of `process.env`). */
export type ConfigEnv = Readonly<Record<string, string | undefined>>;

/** Thrown by `loadConfig` when one or more variables are malformed; nothing is started. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = [...problems];
  }
}

/** Reads a variable, treating an empty/whitespace-only value as "unset" (compose `${VAR:-}`). */
const readText = (env: ConfigEnv, key: string, fallback: string): string => {
  const raw = env[key];
  if (raw === undefined) return fallback;
  const value = raw.trim();
  return value === '' ? fallback : value;
};

/** Absolute `http(s)` URL — the only shape a service address may take (T36 uses it for the player). */
const isHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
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
const readCorsOrigins = (env: ConfigEnv, problems: string[]): readonly string[] => {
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

export const loadConfig = (env: ConfigEnv = process.env): AppConfig => {
  const problems: string[] = [];

  /**
   * Non-negative integer coerced from the env. An empty value is "unset" (compose `${VAR:-}`);
   * anything else must be plain digits inside the inclusive range, or it is reported and the
   * default kept so every malformed variable is listed in one `ConfigError`.
   */
  const readInteger = (key: string, fallback: number, min: number, max: number): number => {
    const raw = readText(env, key, String(fallback));
    if (!/^\d+$/.test(raw)) {
      problems.push(`${key} must be an integer between ${min} and ${max} (got "${raw}")`);
      return fallback;
    }
    const parsed = Number(raw);
    if (parsed < min || parsed > max) {
      problems.push(`${key} must be an integer between ${min} and ${max} (got "${raw}")`);
      return fallback;
    }
    return parsed;
  };

  const apiPortRaw = readText(env, 'API_PORT', String(CONFIG_DEFAULTS.apiPort));
  let apiPort: number = CONFIG_DEFAULTS.apiPort;
  if (!/^\d+$/.test(apiPortRaw)) {
    problems.push(`API_PORT must be an integer between 1 and 65535 (got "${apiPortRaw}")`);
  } else {
    const parsed = Number(apiPortRaw);
    if (parsed < 1 || parsed > 65535) {
      problems.push(`API_PORT must be an integer between 1 and 65535 (got "${apiPortRaw}")`);
    } else {
      apiPort = parsed;
    }
  }

  const importModeRaw = readText(env, 'IMPORT_MODE', CONFIG_DEFAULTS.importMode);
  if (!IMPORT_MODES.includes(importModeRaw as ImportMode)) {
    problems.push(`IMPORT_MODE must be one of ${IMPORT_MODES.join(', ')} (got "${importModeRaw}")`);
  }

  const logLevelRaw = readText(env, 'LOG_LEVEL', CONFIG_DEFAULTS.logLevel);
  if (!LOG_LEVELS.includes(logLevelRaw as LogLevel)) {
    problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')} (got "${logLevelRaw}")`);
  }

  const hubUrl = readText(env, 'HUB_URL', CONFIG_DEFAULTS.hubUrl);
  try {
    const parsed = new URL(hubUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      problems.push(`HUB_URL must be an absolute http(s) URL (got "${hubUrl}")`);
    }
  } catch {
    problems.push(`HUB_URL must be an absolute http(s) URL (got "${hubUrl}")`);
  }

  // In-place is the anime-stack behaviour, so an unset variable means "on"; only `0` opts out.
  const inPlaceRaw = readText(env, 'ANIME_INPLACE', '1');
  if (inPlaceRaw !== '0' && inPlaceRaw !== '1') {
    problems.push(`ANIME_INPLACE must be 0 or 1 (got "${inPlaceRaw}")`);
  }

  const torrentWatchdogRaw = readText(env, 'TORRENT_WATCHDOG', '1');
  if (torrentWatchdogRaw !== '0' && torrentWatchdogRaw !== '1') {
    problems.push(`TORRENT_WATCHDOG must be 0 or 1 (got "${torrentWatchdogRaw}")`);
  }
  const torrentWatchdogMinAgeSeconds = readInteger(
    'TORRENT_WATCHDOG_MIN_AGE_SECONDS',
    CONFIG_DEFAULTS.torrentWatchdogMinAgeSeconds,
    0,
    86_400,
  );
  const torrentWatchdogStrikes = readInteger(
    'TORRENT_WATCHDOG_STRIKES',
    CONFIG_DEFAULTS.torrentWatchdogStrikes,
    1,
    100,
  );
  const torrentWatchdogMaxSwaps = readInteger(
    'TORRENT_WATCHDOG_MAX_SWAPS',
    CONFIG_DEFAULTS.torrentWatchdogMaxSwaps,
    0,
    100,
  );
  const torrentWatchdogProbeTimeoutMs = readInteger(
    'TORRENT_WATCHDOG_PROBE_TIMEOUT_MS',
    CONFIG_DEFAULTS.torrentWatchdogProbeTimeoutMs,
    1_000,
    120_000,
  );

  const transmissionUrl = readText(env, 'TRANSMISSION_URL', CONFIG_DEFAULTS.transmissionUrl);
  try {
    const parsed = new URL(transmissionUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      problems.push(`TRANSMISSION_URL must be an absolute http(s) URL (got "${transmissionUrl}")`);
    }
  } catch {
    problems.push(`TRANSMISSION_URL must be an absolute http(s) URL (got "${transmissionUrl}")`);
  }

  // T36: the player is opt-in and only the api's own address is required to be an absolute URL. The
  // public one may be empty (the bundle then carries it), and the token may be empty in standalone.
  const playerEnabledRaw = readText(env, 'PLAYER_ENABLED', '0');
  if (playerEnabledRaw !== '0' && playerEnabledRaw !== '1') {
    problems.push(`PLAYER_ENABLED must be 0 or 1 (got "${playerEnabledRaw}")`);
  }

  const playerUrl = readText(env, 'PLAYER_URL', CONFIG_DEFAULTS.playerUrl);
  if (playerUrl !== '' && !isHttpUrl(playerUrl)) {
    problems.push(`PLAYER_URL must be an absolute http(s) URL (got "${playerUrl}")`);
  }

  const playerInternalUrl = readText(env, 'PLAYER_INTERNAL_URL', CONFIG_DEFAULTS.playerInternalUrl);
  if (!isHttpUrl(playerInternalUrl)) {
    problems.push(
      `PLAYER_INTERNAL_URL must be an absolute http(s) URL (got "${playerInternalUrl}")`,
    );
  }

  // T41: the same translator the subtitle pipeline uses. An empty value keeps the default (the
  // in-stack service name), because compose passes `${VAR:-}` for optional overrides.
  const translatorUrl = readText(env, 'TRANSLATOR_URL', CONFIG_DEFAULTS.translatorUrl);
  if (!isHttpUrl(translatorUrl)) {
    problems.push(`TRANSLATOR_URL must be an absolute http(s) URL (got "${translatorUrl}")`);
  }

  // Read before the throw below: a malformed origin is a boot error, and the list is derived from
  // the same env read as every other variable.
  const corsOrigins = readCorsOrigins(env, problems);

  if (problems.length > 0) throw new ConfigError(problems);

  return Object.freeze({
    apiPort,
    apiHost: readText(env, 'API_HOST', CONFIG_DEFAULTS.apiHost),
    dbPath: readText(env, 'DB_PATH', CONFIG_DEFAULTS.dbPath),
    hubUrl,
    transmissionUrl,
    hubSubscriberSecret: readText(
      env,
      'HUB_SUBSCRIBER_SECRET',
      CONFIG_DEFAULTS.hubSubscriberSecret,
    ),
    libraryPath: readText(env, 'LIBRARY_PATH', CONFIG_DEFAULTS.libraryPath),
    downloadsPath: readText(env, 'DOWNLOADS_PATH', CONFIG_DEFAULTS.downloadsPath),
    webDist: readText(env, 'WEB_DIST', CONFIG_DEFAULTS.webDist),
    importMode: importModeRaw as ImportMode,
    inPlace: inPlaceRaw !== '0',
    logLevel: logLevelRaw as LogLevel,
    torrentWatchdog: torrentWatchdogRaw !== '0',
    torrentWatchdogMinAgeSeconds,
    torrentWatchdogStrikes,
    torrentWatchdogMaxSwaps,
    torrentWatchdogProbeTimeoutMs,
    playerEnabled: playerEnabledRaw === '1',
    playerUrl,
    playerInternalUrl,
    playerToken: readText(env, 'PLAYER_TOKEN', CONFIG_DEFAULTS.playerToken),
    translatorUrl,
    corsOrigins,
    version: readApiVersion(),
  });
};
