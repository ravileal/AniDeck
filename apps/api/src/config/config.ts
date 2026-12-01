import { DEFAULT_DB_PATH } from '../db/config.js';
import { readApiVersion } from './version.js';
import { assertHttpUrl, isHttpUrl, readCorsOrigins, readInteger, readText } from './env.js';
import type { ConfigEnv } from './env.js';

/**
 * Typed runtime configuration (task T1.3): one source of truth for the env table in
 * docs/contracts.md §Runtime configuration. Defaults are applied here, numbers coerced, and a
 * malformed value fails fast with every problem listed at once. The result is a frozen plain
 * object — no `@nestjs/config`, no string keys leaking into feature code, no secret in `GET /config`.
 */

export type { ConfigEnv } from './env.js';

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
   * `ANIME_INPLACE` — on (default) the torrent lands in `<LIBRARY_PATH>/<Series>/` and the import
   * only records the file where it is (no copy, no rename); `0` restores download-then-copy.
   */
  readonly inPlace: boolean;
  /** `MEDIA_LINKS_DIR` — canonical `SxxExx` view; blank/absent disables it. */
  readonly mediaLinksDir?: string;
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

/** Thrown by `loadConfig` when one or more variables are malformed; nothing is started. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = [...problems];
  }
}

/** `API_PORT` — its own reader because the range check is the only nested branch of the section. */
const readApiPort = (env: ConfigEnv, problems: string[]): number => {
  const raw = readText(env, 'API_PORT', String(CONFIG_DEFAULTS.apiPort));
  if (!/^\d+$/.test(raw)) {
    problems.push(`API_PORT must be an integer between 1 and 65535 (got "${raw}")`);
    return CONFIG_DEFAULTS.apiPort;
  }
  const parsed = Number(raw);
  if (parsed < 1 || parsed > 65535) {
    problems.push(`API_PORT must be an integer between 1 and 65535 (got "${raw}")`);
    return CONFIG_DEFAULTS.apiPort;
  }
  return parsed;
};

/** The first slice of the table: port, mode, log level, hub address and in-place. */
const readCoreSection = (env: ConfigEnv, problems: string[]) => {
  const apiPort = readApiPort(env, problems);

  const importModeRaw = readText(env, 'IMPORT_MODE', CONFIG_DEFAULTS.importMode);
  if (!IMPORT_MODES.includes(importModeRaw as ImportMode)) {
    problems.push(`IMPORT_MODE must be one of ${IMPORT_MODES.join(', ')} (got "${importModeRaw}")`);
  }

  const logLevelRaw = readText(env, 'LOG_LEVEL', CONFIG_DEFAULTS.logLevel);
  if (!LOG_LEVELS.includes(logLevelRaw as LogLevel)) {
    problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')} (got "${logLevelRaw}")`);
  }

  const hubUrl = readText(env, 'HUB_URL', CONFIG_DEFAULTS.hubUrl);
  assertHttpUrl(hubUrl, problems, 'HUB_URL');

  // In-place is the anime-stack behaviour, so an unset variable means "on"; only `0` opts out.
  const inPlaceRaw = readText(env, 'ANIME_INPLACE', '1');
  if (inPlaceRaw !== '0' && inPlaceRaw !== '1') {
    problems.push(`ANIME_INPLACE must be 0 or 1 (got "${inPlaceRaw}")`);
  }

  return { apiPort, importModeRaw, logLevelRaw, hubUrl, inPlaceRaw };
};

/** The watchdog block: its switch and the four numeric budgets, in table order. */
const readWatchdogSection = (env: ConfigEnv, problems: string[]) => {
  const torrentWatchdogRaw = readText(env, 'TORRENT_WATCHDOG', '1');
  if (torrentWatchdogRaw !== '0' && torrentWatchdogRaw !== '1') {
    problems.push(`TORRENT_WATCHDOG must be 0 or 1 (got "${torrentWatchdogRaw}")`);
  }

  const torrentWatchdogMinAgeSeconds = readInteger(env, problems, {
    key: 'TORRENT_WATCHDOG_MIN_AGE_SECONDS',
    fallback: CONFIG_DEFAULTS.torrentWatchdogMinAgeSeconds,
    min: 0,
    max: 86_400,
  });
  const torrentWatchdogStrikes = readInteger(env, problems, {
    key: 'TORRENT_WATCHDOG_STRIKES',
    fallback: CONFIG_DEFAULTS.torrentWatchdogStrikes,
    min: 1,
    max: 100,
  });
  const torrentWatchdogMaxSwaps = readInteger(env, problems, {
    key: 'TORRENT_WATCHDOG_MAX_SWAPS',
    fallback: CONFIG_DEFAULTS.torrentWatchdogMaxSwaps,
    min: 0,
    max: 100,
  });
  const torrentWatchdogProbeTimeoutMs = readInteger(env, problems, {
    key: 'TORRENT_WATCHDOG_PROBE_TIMEOUT_MS',
    fallback: CONFIG_DEFAULTS.torrentWatchdogProbeTimeoutMs,
    min: 1_000,
    max: 120_000,
  });

  return {
    torrentWatchdogRaw,
    torrentWatchdogMinAgeSeconds,
    torrentWatchdogStrikes,
    torrentWatchdogMaxSwaps,
    torrentWatchdogProbeTimeoutMs,
  };
};

/**
 * The service-address block: the download client, the player (T36) and the translator (T41).
 *
 * The player is opt-in and only the api's own address is required to be an absolute URL. The
 * public one may be empty (the bundle then carries it), and the token may be empty in standalone.
 */
const readServiceSection = (env: ConfigEnv, problems: string[]) => {
  const transmissionUrl = readText(env, 'TRANSMISSION_URL', CONFIG_DEFAULTS.transmissionUrl);
  assertHttpUrl(transmissionUrl, problems, 'TRANSMISSION_URL');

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

  return { transmissionUrl, playerEnabledRaw, playerUrl, playerInternalUrl, translatorUrl };
};

export const loadConfig = (env: ConfigEnv = process.env): AppConfig => {
  const problems: string[] = [];

  // Each section reads and validates its variables in table order; the sections themselves are
  // called in that same order, so `ConfigError.problems` lists every malformed variable exactly as
  // it always has. Reading a malformed origin is a boot error, from the same env read as the rest.
  const core = readCoreSection(env, problems);
  const watchdog = readWatchdogSection(env, problems);
  const services = readServiceSection(env, problems);
  const corsOrigins = readCorsOrigins(env, problems);

  if (problems.length > 0) throw new ConfigError(problems);

  return Object.freeze({
    apiPort: core.apiPort,
    apiHost: readText(env, 'API_HOST', CONFIG_DEFAULTS.apiHost),
    dbPath: readText(env, 'DB_PATH', CONFIG_DEFAULTS.dbPath),
    hubUrl: core.hubUrl,
    transmissionUrl: services.transmissionUrl,
    hubSubscriberSecret: readText(
      env,
      'HUB_SUBSCRIBER_SECRET',
      CONFIG_DEFAULTS.hubSubscriberSecret,
    ),
    libraryPath: readText(env, 'LIBRARY_PATH', CONFIG_DEFAULTS.libraryPath),
    downloadsPath: readText(env, 'DOWNLOADS_PATH', CONFIG_DEFAULTS.downloadsPath),
    webDist: readText(env, 'WEB_DIST', CONFIG_DEFAULTS.webDist),
    importMode: core.importModeRaw as ImportMode,
    inPlace: core.inPlaceRaw !== '0',
    mediaLinksDir: readText(env, 'MEDIA_LINKS_DIR', '').trim() || undefined,
    logLevel: core.logLevelRaw as LogLevel,
    torrentWatchdog: watchdog.torrentWatchdogRaw !== '0',
    torrentWatchdogMinAgeSeconds: watchdog.torrentWatchdogMinAgeSeconds,
    torrentWatchdogStrikes: watchdog.torrentWatchdogStrikes,
    torrentWatchdogMaxSwaps: watchdog.torrentWatchdogMaxSwaps,
    torrentWatchdogProbeTimeoutMs: watchdog.torrentWatchdogProbeTimeoutMs,
    playerEnabled: services.playerEnabledRaw === '1',
    playerUrl: services.playerUrl,
    playerInternalUrl: services.playerInternalUrl,
    playerToken: readText(env, 'PLAYER_TOKEN', CONFIG_DEFAULTS.playerToken),
    translatorUrl: services.translatorUrl,
    corsOrigins,
    version: readApiVersion(),
  });
};
