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
  logLevel: 'info' as LogLevel,
  torrentWatchdog: true,
  torrentWatchdogIntervalMs: 60_000,
  torrentWatchdogMinAgeSeconds: 180,
  torrentWatchdogStrikes: 2,
  torrentWatchdogMaxSwaps: 2,
  torrentWatchdogProbeTimeoutMs: 20_000,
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
  readonly logLevel: LogLevel;
  /** `TORRENT_WATCHDOG=0` disables the probe/swap loop entirely (T28.3). */
  readonly torrentWatchdog: boolean;
  /** Probe cadence of the watchdog. */
  readonly torrentWatchdogIntervalMs: number;
  /** A queue row younger than this is never judged (a torrent needs time to find peers). */
  readonly torrentWatchdogMinAgeSeconds: number;
  /** Consecutive bad verdicts before a swap. */
  readonly torrentWatchdogStrikes: number;
  /** Swaps allowed per chain; past it the row fails with `no_healthy_peers`. */
  readonly torrentWatchdogMaxSwaps: number;
  /** Budget of one synchronous `POST /run` call to the hub. */
  readonly torrentWatchdogProbeTimeoutMs: number;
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

  const torrentWatchdogRaw = readText(env, 'TORRENT_WATCHDOG', '1');
  if (torrentWatchdogRaw !== '0' && torrentWatchdogRaw !== '1') {
    problems.push(`TORRENT_WATCHDOG must be 0 or 1 (got "${torrentWatchdogRaw}")`);
  }
  const torrentWatchdogIntervalMs = readInteger(
    'TORRENT_WATCHDOG_INTERVAL_MS',
    CONFIG_DEFAULTS.torrentWatchdogIntervalMs,
    1_000,
    3_600_000,
  );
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
    logLevel: logLevelRaw as LogLevel,
    torrentWatchdog: torrentWatchdogRaw !== '0',
    torrentWatchdogIntervalMs,
    torrentWatchdogMinAgeSeconds,
    torrentWatchdogStrikes,
    torrentWatchdogMaxSwaps,
    torrentWatchdogProbeTimeoutMs,
    version: readApiVersion(),
  });
};
