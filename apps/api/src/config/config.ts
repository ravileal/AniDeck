import { IMPLEMENTED_IDS, RESEARCH_ONLY } from '@ravileal/anideck-indexers';
import { DEFAULT_DB_PATH } from '../db/config.js';
import { resolveApiVersion } from './version.js';
import { assertHttpUrl, isHttpUrl, readCorsOrigins, readInteger, readText } from './env.js';
import type { ConfigEnv } from './env.js';
import {
  OUTBOX_DEFAULTS,
  TRANSLATION_DEFAULTS,
  readOutboxSection,
  readTranslationSection,
} from './config.sections.js';
import { readSwitch } from './config.switch.js';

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
  hubLogsToken: '',
  libraryPath: './data/animes',
  downloadsPath: './data/downloads',
  webDist: '../web/dist',
  importMode: 'copy' as ImportMode,
  /** `ANIME_INPLACE=1` (the anime-stack default) downloads straight into the library folder. */
  inPlace: true,
  libraryScanOnBoot: true,
  logLevel: 'info' as LogLevel,
  torrentWatchdog: true,
  torrentWatchdogMinAgeSeconds: 60,
  torrentWatchdogStrikes: 2,
  torrentWatchdogMaxSwaps: 2,
  torrentWatchdogProbeTimeoutMs: 20_000,
  torrentWatchdogStallSeconds: 60,
  torrentReconcileMinAgeSeconds: 60,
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
  /** Task 4: translator control-plane knobs and the shared callback token. */
  ...TRANSLATION_DEFAULTS,
  /**
   * `CORS_ORIGINS`, comma separated. Empty (or `*`) means "echo any origin": the player lives on
   * another origin and the api authenticates it with `X-Player-Token`, never with a cookie, so the
   * safe default is the one that cannot break the TV on a new LAN address (see `common/cors.ts`).
   */
  corsOrigins: Object.freeze([]) as readonly string[],
  /** `ANIME_INDEXERS`; empty/absent = every implemented indexer (the old hardcoded behaviour). */
  indexers: Object.freeze([...IMPLEMENTED_IDS]) as readonly string[],
  /** Spec 59: durable `download.queued` retry/backoff knobs (ms unless noted). */
  ...OUTBOX_DEFAULTS,
});

export interface AppConfig {
  readonly apiPort: number;
  readonly apiHost: string;
  readonly dbPath: string;
  /** HMAC verification is disabled while this is empty (contracts §Runtime configuration). */
  readonly hubSubscriberSecret: string;
  /** Scoped `x-log-token` for the hub logs API (`service=anideck`); empty disables logs with 503. */
  readonly hubLogsToken?: string;
  readonly hubUrl: string;
  /** Transmission RPC endpoint the pack-file selection reads (T9.20). */
  readonly transmissionUrl: string;
  readonly libraryPath: string;
  readonly downloadsPath: string;
  /** Directory the api serves at `/` — the built web bundle, single ingress. */
  readonly webDist: string;
  readonly importMode: ImportMode;
  /**
   * `ANIME_INPLACE` — on (default) the import only records the file the torrent already placed in
   * `<LIBRARY_PATH>/<Series>/`; `0` restores download-then-copy.
   */
  readonly inPlace: boolean;
  /** `LIBRARY_SCAN_ON_BOOT=0` keeps `POST /api/v1/library/scan` as the only path (T91). */
  readonly libraryScanOnBoot: boolean;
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
  /** No-progress threshold (seconds) before triggering a fallback swap on a healthy torrent. */
  readonly torrentWatchdogStallSeconds: number;
  /** How long a `queued`/`published` row may be missing from the client before it fails. */
  readonly torrentReconcileMinAgeSeconds: number;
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
  /** `TRANSLATION_JOB_TOKEN`, compared timing-safe on the executor callback; empty disables it. */
  readonly translationJobToken: string;
  /** `TRANSLATION_LEASE_TTL_MS`, how long a claimed job lease survives without heartbeat. */
  readonly translationLeaseTtlMs: number;
  /** `TRANSLATION_HEARTBEAT_MS`, interval of lease renewal and health pings for a running job. */
  readonly translationHeartbeatMs: number;
  /** `TRANSLATION_EPHEMERAL_NAME`, service name used in the hub wake URL. */
  readonly translationEphemeralName: string;
  /**
   * `CORS_ORIGINS` as normalized origins (`scheme://host[:port]`, no path, no trailing slash).
   * Empty means "reflect any origin" — the browser-facing default documented in `common/cors.ts`.
   */
  readonly corsOrigins: readonly string[];
  /** `ANIME_INDEXERS` normalized registry ids; validated at boot, unknown/research-only fails. */
  readonly indexers: readonly string[];
  /** Spec 59: first retry delay after a failed `download.queued` delivery. */
  readonly outboxRetryBaseMs: number;
  /** Spec 59: cap of the exponential retry delay. */
  readonly outboxRetryMaxMs: number;
  /** Spec 59: failed attempts before the outbox and queue row become `failed`. */
  readonly outboxMaxAttempts: number;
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

const readApiPort = (env: ConfigEnv, problems: string[]): number =>
  readInteger(env, problems, {
    key: 'API_PORT',
    fallback: CONFIG_DEFAULTS.apiPort,
    min: 1,
    max: 65_535,
  });

/** The first slice of the table: port, host, mode, log level, hub address, in-place, boot scan. */
const readCoreSection = (env: ConfigEnv, problems: string[]) => {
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
  const inPlaceRaw = readSwitch(env, problems, { key: 'ANIME_INPLACE' });
  const libraryScanOnBootRaw = readSwitch(env, problems, { key: 'LIBRARY_SCAN_ON_BOOT' });

  return {
    apiPort: readApiPort(env, problems),
    apiHost: readText(env, 'API_HOST', CONFIG_DEFAULTS.apiHost),
    hubUrl,
    importMode: importModeRaw as ImportMode,
    logLevel: logLevelRaw as LogLevel,
    inPlace: inPlaceRaw !== '0',
    libraryScanOnBoot: libraryScanOnBootRaw !== '0',
  };
};

/** The watchdog block: its switch, the four probe budgets and the orphan grace window. */
const readWatchdogSection = (env: ConfigEnv, problems: string[]) => {
  const torrentWatchdogRaw = readSwitch(env, problems, { key: 'TORRENT_WATCHDOG' });

  const torrentWatchdogMinAgeSeconds = readInteger(env, problems, {
    key: 'TORRENT_WATCHDOG_MIN_AGE_SECONDS',
    fallback: CONFIG_DEFAULTS.torrentWatchdogMinAgeSeconds,
    min: 0,
    max: 60,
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
  const torrentWatchdogStallSeconds = readInteger(env, problems, {
    key: 'TORRENT_WATCHDOG_STALL_SECONDS',
    fallback: CONFIG_DEFAULTS.torrentWatchdogStallSeconds,
    min: 0,
    max: 300,
  });
  const torrentReconcileMinAgeSeconds = readInteger(env, problems, {
    key: 'TORRENT_RECONCILE_MIN_AGE_SECONDS',
    fallback: CONFIG_DEFAULTS.torrentReconcileMinAgeSeconds,
    min: 0,
    max: 60,
  });

  return {
    torrentWatchdog: torrentWatchdogRaw !== '0',
    torrentWatchdogMinAgeSeconds,
    torrentWatchdogStrikes,
    torrentWatchdogMaxSwaps,
    torrentWatchdogProbeTimeoutMs,
    torrentWatchdogStallSeconds,
    torrentReconcileMinAgeSeconds,
  };
};

/**
 * The service-address block: the download client, the player (T36) and the translator (T41). Only
 * the api's own player address must be an absolute URL; the public origin and token may be empty.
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

/**
 * `ANIME_INDEXERS` → normalized registry ids. The registry owns the lists, so an unknown or
 * research-only entry is reported naming the implemented ids and the boot fails (never a silent
 * fallback); blank entries are dropped, and a list with nothing left is unset.
 */
const readIndexers = (env: ConfigEnv, problems: string[]): readonly string[] => {
  const raw = readText(env, 'ANIME_INDEXERS', '');
  const parsed = [
    ...new Set(
      raw
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry !== ''),
    ),
  ];
  if (parsed.length === 0) return CONFIG_DEFAULTS.indexers;

  const implemented = IMPLEMENTED_IDS.join(', ');
  const problemsBefore = problems.length;
  problems.push(
    ...parsed.flatMap((name) => {
      const research = RESEARCH_ONLY.find((entry) => entry.id === name);
      if (research !== undefined) {
        return [
          `ANIME_INDEXERS indexer "${name}" is research-only: ${research.blocker} ` +
            `(evidence: ${research.evidence}); implemented: ${implemented}`,
        ];
      }
      if ((IMPLEMENTED_IDS as readonly string[]).includes(name)) return [];
      return [
        `ANIME_INDEXERS unknown indexer "${name}"; implemented: ${implemented}; ` +
          `research-only: ${RESEARCH_ONLY.map((entry) => entry.id).join(', ')}`,
      ];
    }),
  );
  return problems.length === problemsBefore ? Object.freeze(parsed) : CONFIG_DEFAULTS.indexers;
};

export const loadConfig = (env: ConfigEnv = process.env): AppConfig => {
  const problems: string[] = [];
  // Sections read/validate in table order, so ConfigError.problems lists every malformed variable
  // exactly as before; a malformed origin is a boot error from this same env read.
  const core = readCoreSection(env, problems);
  const watchdog = readWatchdogSection(env, problems);
  const services = readServiceSection(env, problems);
  const corsOrigins = readCorsOrigins(env, problems);
  const indexers = readIndexers(env, problems);
  const outbox = readOutboxSection(env, problems);
  const translation = readTranslationSection(env, problems);
  const version = resolveApiVersion(env);
  if (version.problem !== undefined) problems.push(version.problem);

  if (problems.length > 0) throw new ConfigError(problems);

  return Object.freeze({
    ...core,
    dbPath: readText(env, 'DB_PATH', CONFIG_DEFAULTS.dbPath),
    transmissionUrl: services.transmissionUrl,
    hubSubscriberSecret: readText(
      env,
      'HUB_SUBSCRIBER_SECRET',
      CONFIG_DEFAULTS.hubSubscriberSecret,
    ),
    hubLogsToken: readText(env, 'HUB_LOGS_TOKEN', CONFIG_DEFAULTS.hubLogsToken),
    libraryPath: readText(env, 'LIBRARY_PATH', CONFIG_DEFAULTS.libraryPath),
    downloadsPath: readText(env, 'DOWNLOADS_PATH', CONFIG_DEFAULTS.downloadsPath),
    webDist: readText(env, 'WEB_DIST', CONFIG_DEFAULTS.webDist),
    mediaLinksDir: readText(env, 'MEDIA_LINKS_DIR', '').trim() || undefined,
    ...watchdog,
    playerEnabled: services.playerEnabledRaw === '1',
    playerUrl: services.playerUrl,
    playerInternalUrl: services.playerInternalUrl,
    playerToken: readText(env, 'PLAYER_TOKEN', CONFIG_DEFAULTS.playerToken),
    translatorUrl: services.translatorUrl,
    ...translation,
    corsOrigins,
    indexers,
    ...outbox,
    version: version.version,
  });
};
