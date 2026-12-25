/**
 * The deployment environment contract: three sources, one table.
 *
 * `loadConfig` owns the api's defaults, `infra/sandbox/docker-compose.yml` + `.env.example` own
 * what the sandbox hands the container, and the media-stack checkout (`docker-compose.yml` + the
 * `anime.yml` overlay + the optional `player.yml`) owns production. Nothing compares the three, and
 * the drift is not cosmetic — each rule below is a way the api boots on a value nobody chose:
 *
 *   - a key the code reads that the deployment never sets, so the code default silently decides;
 *   - an alias: compose feeds `LOG_LEVEL` from `API_LOG_LEVEL` in the sandbox and from
 *     `ANIME_LOG_LEVEL` in production, `HUB_URL` from `ANIME_HUB_URL`, `IMPORT_MODE` from
 *     `ANIME_IMPORT_MODE`, `PLAYER_URL` from `PLAYER_PUBLIC_URL`, and prefixes five watchdog keys
 *     with `ANIME_`. Read the wrong name in a runbook and the knob is inert;
 *   - `ANIME_INPLACE`: the api builds the torrent's `dir` from it and the client decides where the
 *     bytes land, so the two have to mean the same thing in one deployment;
 *   - `PLAYER_ENABLED`: whether the playback routes answer at all;
 *   - `PLAYER_URL` / `PLAYER_INTERNAL_URL`: the public origin handed to the web and the in-stack
 *     address the api calls. A deployment that sets neither leaves every playback answer on
 *     `player_url_unset`; one that points `PLAYER_URL` at the service name hands the browser an
 *     origin only the compose network resolves;
 *   - a template key nothing consumes — a knob that documents a behaviour nobody implements.
 *
 * The ratchet: `findingsOf()` derives violations from the files and `KNOWN_SPLITS` pins the ones
 * that exist today. The two must agree in both directions — an unpinned violation fails, and a pin
 * that no longer reproduces fails too, so closing a split means deleting its entry. Every pin is an
 * id that names the deployment and the key, so the list reads as the current state of the contract.
 *
 * The switches the api could not see are wired now, and what keeps them wired is the rule, not a
 * pin: `ANIME_INPLACE` reaches the api in both deployments with the exact expression the downloader
 * reads, `PLAYER_ENABLED` is set wherever a player service is declared, the sandbox api gets
 * `MEDIA_LINKS_DIR`, and production hands the api both player origins with the public one on the
 * ingress rather than on the service. Delete one of those lines and these specs fail.
 *
 * What this spec cannot see: the host `.env` (gitignored — a deploy may set any of these at
 * runtime), the secrets `setup.sh` writes into it, whether production actually runs `PLAYER=1`
 * (only that the overlay declares the service), and Docker's merge of an image's own `ENV` (the api
 * image sets only `NODE_ENV`). It judges the files that ship, which is what a review can change.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/config.js';
import type { AppConfig } from '../../src/config/config.js';
import { readText, repoRoot } from '../contract/source.js';

// ---------------------------------------------------------------------------------------------
// Reader — compose `environment` blocks and `.env` templates, without a YAML dependency
// ---------------------------------------------------------------------------------------------
/**
 * The reader walks lines instead of parsing YAML. Both files put every variable on one line inside
 * `environment:`, either as `- KEY=value` (media-stack) or `KEY: value` (sandbox), and nothing else
 * in them nests deeper than the two levels this needs. `scripts/contract-drift.mjs` reads source
 * the same way; the alternative was a new dependency for two files.
 *
 * The self-checks below assert the shapes this reader is supposed to produce, so a file that
 * changes form fails loudly instead of turning every assertion vacuous.
 */
interface EnvEntry {
  /** The value as written, quotes removed. */
  readonly raw: string;
  /** The `NAME` in `${NAME...}`, or `null` when the value is a literal. */
  readonly source: string | null;
  /** Default of `${NAME:-default}` / `${NAME-default}`; `null` when there is none (`:?`). */
  readonly fallback: string | null;
}

type ServiceEnv = ReadonlyMap<string, EnvEntry>;

const INTERPOLATION = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?])([^}]*))?\}$/;

const unquote = (value: string): string => {
  const first = value.at(0);
  return value.length >= 2 && (first === '"' || first === "'") && value.at(-1) === first
    ? value.slice(1, -1)
    : value;
};

const entryOf = (raw: string): EnvEntry => {
  const value = unquote(raw.trim());
  const match = INTERPOLATION.exec(value);
  if (match === null) return { raw: value, source: null, fallback: null };
  // `:?` / `?` make compose refuse to boot when the variable is unset: no default to read.
  const operator = match[2];
  const hasFallback = operator === ':-' || operator === '-';
  return {
    raw: value,
    source: match[1] ?? null,
    fallback: hasFallback ? (match[3] ?? '') : null,
  };
};

/** `service → {KEY: entry}` for every service that declares an `environment` block. */
const parseCompose = (text: string): Map<string, Map<string, EnvEntry>> => {
  const services = new Map<string, Map<string, EnvEntry>>();
  let inServices = false;
  let service: Map<string, EnvEntry> | null = null;
  /** Indent of the `environment:` line, or -1 when the scanner is outside a block. */
  let envIndent = -1;
  for (const original of text.split('\n')) {
    const line = original.replace(/\t/g, '  ');
    const body = line.trim();
    if (body === '' || body.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inServices = body === 'services:';
      service = null;
      envIndent = -1;
      continue;
    }
    if (!inServices) continue;
    if (indent === 2 && body.endsWith(':')) {
      const name = body.slice(0, -1).trim();
      const existing = services.get(name);
      service = existing ?? new Map<string, EnvEntry>();
      services.set(name, service);
      envIndent = -1;
      continue;
    }
    if (service === null) continue;
    if (envIndent === -1) {
      if (body === 'environment:') envIndent = indent;
      continue;
    }
    if (indent <= envIndent) {
      envIndent = -1;
      continue;
    }
    const listForm = /^-(?:\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(body);
    const mapForm = listForm ?? /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(body);
    if (mapForm?.[1] !== undefined) service.set(mapForm[1], entryOf(mapForm[2] ?? ''));
  }
  return services;
};

interface EnvTemplate {
  readonly path: string;
  /** `KEY=value` lines: a value the deployment ships. */
  readonly set: ReadonlyMap<string, string>;
  /** `# KEY=value` lines: a knob the template mentions but does not set. */
  readonly commented: ReadonlySet<string>;
}

const ASSIGNMENT = /^([A-Z_][A-Z0-9_]*)=(.*)$/;
const COMMENTED_ASSIGNMENT = /^#\s*([A-Z_][A-Z0-9_]*)=/;

const parseEnvTemplate = (path: string, text: string): EnvTemplate => {
  const set = new Map<string, string>();
  const commented = new Set<string>();
  for (const line of text.split('\n')) {
    const assigned = ASSIGNMENT.exec(line);
    if (assigned?.[1] !== undefined) {
      set.set(assigned[1], assigned[2] ?? '');
      continue;
    }
    const mentioned = COMMENTED_ASSIGNMENT.exec(line);
    if (mentioned?.[1] !== undefined) commented.add(mentioned[1]);
  }
  return { path, set, commented };
};

// ---------------------------------------------------------------------------------------------
// Text corpora — "does anything consume this name?"
// ---------------------------------------------------------------------------------------------
const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mjs',
  '.js',
  '.sh',
  '.yml',
  '.yaml',
  '.json',
  '.conf',
  '.py',
  '.html',
]);
const SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'coverage',
  '.nx',
  '.ruff_cache',
]);

const isText = (path: string): boolean =>
  TEXT_EXTENSIONS.has(extname(path)) && !/\.(spec|test)\.tsx?$/.test(path);

/**
 * Everything a name could be consumed by, minus comments. Specs are excluded on purpose: a test
 * that mentions `WEB_BIND` to assert nobody reads it is not a consumer.
 */
const collectText = (root: string): string => {
  const chunks: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) walk(child);
        continue;
      }
      if (!isText(child)) continue;
      try {
        chunks.push(readFileSync(child, 'utf8'));
      } catch {
        // Unreadable is not a consumer; the name simply will not be found there.
      }
    }
  };
  walk(root);
  return chunks
    .join('\n')
    .split('\n')
    .filter((line) => {
      const body = line.trimStart();
      return !body.startsWith('#') && !body.startsWith('//');
    })
    .join('\n');
};

// ---------------------------------------------------------------------------------------------
// Deployments
// ---------------------------------------------------------------------------------------------
type DeploymentId = 'sandbox' | 'production';

/**
 * Production lives in a sibling checkout (`../media-stack` under `~/projects`), not in this repo.
 * `MEDIA_STACK_DIR` points at it explicitly; otherwise the nearest ancestor with a `media-stack`
 * child wins, so a worktree deep under `~/projects` still finds it.
 */
const discoverMediaStack = (): string | null => {
  const override = process.env['MEDIA_STACK_DIR'];
  if (override !== undefined && existsSync(join(override, 'docker-compose.yml'))) return override;
  let dir = repoRoot();
  for (;;) {
    const candidate = join(dirname(dir), 'media-stack');
    if (existsSync(join(candidate, 'docker-compose.yml'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
};

interface Deployment {
  readonly id: DeploymentId;
  /** The api service's environment, overlays merged in the order `setup.sh` passes them. */
  readonly api: ServiceEnv;
  readonly downloader: ServiceEnv;
  readonly player: ServiceEnv | null;
  readonly template: EnvTemplate | null;
  /** Names this deployment can set: its template plus what its setup script assigns. */
  readonly plumbed: ReadonlySet<string>;
  /** Text that could consume a variable (compose, scripts, code; comments and specs stripped). */
  readonly consumers: string;
}

/** `KEY=` names in a shell script: how `setup.sh` publishes a knob into the generated `.env`. */
const shellAssignments = (text: string): Set<string> => {
  const names = new Set<string>();
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('#')) continue;
    for (const match of line.matchAll(/(?:^|[\s"'])([A-Z][A-Z0-9_]*)=/g)) {
      if (match[1] !== undefined) names.add(match[1]);
    }
  }
  return names;
};

const loadDeployment = (
  id: DeploymentId,
  spec: {
    readonly consumeFrom: string;
    readonly compose: readonly string[];
    readonly template: string;
    readonly player: string;
  },
): Deployment | null => {
  const files = spec.compose.filter((file) => existsSync(file));
  if (files.length === 0) return null;
  const compose = parseCompose(files.map((file) => readFileSync(file, 'utf8')).join('\n'));
  const playerCompose = existsSync(spec.player)
    ? parseCompose(readFileSync(spec.player, 'utf8'))
    : null;
  // The media-stack checkout still names the production service `anime-tracker`; the
  // deploy phase renames it, and until then reading `anideck` would silently drop
  // production from every assertion below.
  const apiName = id === 'production' ? 'anime-tracker' : 'api';
  const api = compose.get(apiName);
  if (api === undefined) return null;

  const template = existsSync(spec.template)
    ? parseEnvTemplate(spec.template, readFileSync(spec.template, 'utf8'))
    : null;

  const setupScripts = [
    join(dirname(spec.template), 'setup.sh'),
    join(repoRoot(), 'scripts/sandbox-up.sh'),
  ]
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, 'utf8'));
  const plumbed = new Set<string>(template?.set.keys() ?? []);
  for (const name of template?.commented ?? []) plumbed.add(name);
  for (const text of setupScripts) for (const name of shellAssignments(text)) plumbed.add(name);

  return {
    id,
    api,
    downloader: compose.get('transmission') ?? new Map<string, EnvEntry>(),
    player: playerCompose?.get('player') ?? null,
    template,
    plumbed,
    consumers: collectText(spec.consumeFrom) + collectText(repoRoot()),
  };
};

const SANDBOX_DIR = join(repoRoot(), 'infra/sandbox');

const SANDBOX = loadDeployment('sandbox', {
  consumeFrom: repoRoot(),
  compose: [join(SANDBOX_DIR, 'docker-compose.yml')],
  template: join(SANDBOX_DIR, '.env.example'),
  player: join(SANDBOX_DIR, 'docker-compose.yml'),
});
if (SANDBOX === null) throw new Error(`sandbox: no api service in ${SANDBOX_DIR}`);

const MEDIA_STACK = discoverMediaStack();
const PRODUCTION =
  MEDIA_STACK === null
    ? null
    : loadDeployment('production', {
        consumeFrom: MEDIA_STACK,
        // `setup.sh` passes the overlays in this order; later files win.
        compose: [
          join(MEDIA_STACK, 'docker-compose.yml'),
          join(MEDIA_STACK, 'docker-compose.anime.yml'),
        ],
        template: join(MEDIA_STACK, '.env.example'),
        // Opt-in overlay (PLAYER=1): present means this stack can run a player.
        player: join(MEDIA_STACK, 'docker-compose.player.yml'),
      });

const DEPLOYMENTS: readonly Deployment[] = PRODUCTION === null ? [SANDBOX] : [SANDBOX, PRODUCTION];

// ---------------------------------------------------------------------------------------------
// The code side — which names the api actually reads
// ---------------------------------------------------------------------------------------------
/**
 * The api reads two kinds of environment: the ones `loadConfig` turns into `AppConfig`, and a
 * handful at their use site (a path, a pair of RPC credentials, a ratio read at call time). The
 * census test below keeps the two lists equal to the source, so a new `process.env[...]` cannot
 * appear without being classified here — and, once classified, without a deployment entry.
 */
const CONFIG_SOURCES = ['apps/api/src/config/config.ts', 'apps/api/src/config/config.sections.ts'];
const ENV_SOURCE = 'apps/api/src/config/env.ts';

/** Names passed to `readText`/`readInteger`/`readCorsOrigins`, wherever the reader lives. */
const configKeys = (): string[] => {
  const keys = new Set<string>();
  for (const file of [...CONFIG_SOURCES, ENV_SOURCE]) {
    const text = readText(file);
    for (const match of text.matchAll(/readText\(\s*env,\s*'([A-Z0-9_]+)'/g))
      keys.add(match[1] ?? '');
    for (const match of text.matchAll(/key:\s*'([A-Z0-9_]+)'/g)) keys.add(match[1] ?? '');
  }
  keys.delete('');
  return [...keys].sort();
};

const CONFIG_KEYS = configKeys();

/** Read outside `loadConfig`, at the site that needs them. */
const USE_SITE_KEYS = [
  'APP_VERSION',
  'DB_CLIENT',
  'DB_URL',
  'SEASON_CACHE_PATH',
  'TRANSMISSION_PASS',
  'TRANSMISSION_USER',
  'WATCHED_REMAINING_RATIO',
] as const;

const apiSources = (): string[] => {
  const files: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(repoRoot(), relative), { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(entry.name))
        files.push(child);
    }
  };
  walk('apps/api/src');
  return files.sort();
};

/** Every name the api reads directly from `process.env` or an `env` record, specs excluded. */
const useSiteReads = (): string[] => {
  const reads = new Set<string>();
  for (const file of apiSources()) {
    const text = readText(file);
    for (const match of text.matchAll(/process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g))
      reads.add(match[1] ?? '');
    for (const match of text.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) reads.add(match[1] ?? '');
  }
  reads.delete('');
  return [...reads].sort();
};

// ---------------------------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------------------------
type Rule =
  | 'covered'
  | 'in-place'
  | 'inert-knob'
  | 'player'
  | 'player-origin'
  | 'alias-seed'
  | 'dead-key'
  | 'unread';

interface Finding {
  readonly deployment: DeploymentId;
  readonly rule: Rule;
  readonly key: string;
  readonly note: string;
}

/** Stable id used by both the ratchet and its failure messages. */
const idOf = (finding: Finding): string => `${finding.deployment}/${finding.rule}/${finding.key}`;

/** What `loadConfig` produces with an empty environment: every default this spec reasons about. */
const CODE_DEFAULTS = loadConfig({});

/**
 * A default that is safe to boot on, with the `AppConfig` field that carries it. `value` is the
 * default the reasoning depends on; the table is checked against `loadConfig({})`, so a changed
 * default fails here instead of quietly making the deployment unsafe.
 */
interface SafeDefault {
  readonly field: keyof AppConfig;
  readonly value: unknown;
  readonly why: string;
}

const HUB_LOGS_SAFE: SafeDefault = {
  field: 'hubLogsToken',
  value: '',
  why: 'empty token disables the logs view with 503 logs_unavailable; no deployment ships a token in git',
};
const CORS_SAFE: SafeDefault = {
  field: 'corsOrigins',
  value: [],
  why: 'empty means "echo any origin" (common/cors.ts): the player lives on another origin and the api authenticates it with X-Player-Token, never a cookie',
};
const MEDIA_LINKS_SAFE: SafeDefault = {
  field: 'mediaLinksDir',
  value: undefined,
  why: 'optional Plex/Jellyfin view; unset disables it',
};
/**
 * T91 — neither stack sets it, and both should behave the same way: a deployment whose library has
 * files the database never imported must adopt them at boot instead of waiting for an operator.
 */
const BOOT_SCAN_SAFE: SafeDefault = {
  field: 'libraryScanOnBoot',
  value: true,
  why: 'on by default: the folder the stack is pointed at is adopted at boot; `0` opts out',
};

/**
 * T-orphan — neither stack sets it, and both stacks should behave the same way: a row whose torrent has
 * been absent from the client for one minute is not coming back, and `0` would accuse a row the
 * executor has not added yet.
 */
const RECONCILE_WINDOW_SAFE: SafeDefault = {
  field: 'torrentReconcileMinAgeSeconds',
  value: 60,
  why: 'the 60 s grace window is the behaviour both stacks want; `0` would fail a row the executor has not added yet',
};

/**
 * Stall threshold — neither stack sets it, and both should behave the same way: a healthy torrent
 * that shows no download progress for one minute and is below 90% triggers a fallback swap.
 */
const STALL_WINDOW_SAFE: SafeDefault = {
  field: 'torrentWatchdogStallSeconds',
  value: 60,
  why: '60 s no-progress threshold matches the min-age default; `0` disables stall-based swaps',
};

/** Spec 59 — the durable outbox defaults are the documented retry behaviour both stacks boot on. */
const OUTBOX_BASE_SAFE: SafeDefault = {
  field: 'outboxRetryBaseMs',
  value: 5_000,
  why: '5 s first retry is the documented default; neither stack overrides the outbox knobs',
};
const OUTBOX_MAX_SAFE: SafeDefault = {
  field: 'outboxRetryMaxMs',
  value: 3_600_000,
  why: '1 h cap is the documented default; neither stack overrides the outbox knobs',
};
const OUTBOX_ATTEMPTS_SAFE: SafeDefault = {
  field: 'outboxMaxAttempts',
  value: 20,
  why: '20 attempts is the documented default before the visible failed state; neither stack overrides it',
};

/** Task 4 — the translator control-plane defaults both stacks boot on when they do not set them. */
const TRANSLATION_JOB_TOKEN_SAFE: SafeDefault = {
  field: 'translationJobToken',
  value: '',
  why: 'empty token rejects every executor callback with 401; no deployment ships the shared secret in git',
};
const TRANSLATION_LEASE_TTL_SAFE: SafeDefault = {
  field: 'translationLeaseTtlMs',
  value: 300_000,
  why: '5 min lease TTL is the documented default; heartbeat renews it while a batch job runs',
};
const TRANSLATION_HEARTBEAT_SAFE: SafeDefault = {
  field: 'translationHeartbeatMs',
  value: 60_000,
  why: '60 s heartbeat keeps the lease and the ephemeral translator alive during long jobs',
};
const TRANSLATION_EPHEMERAL_NAME_SAFE: SafeDefault = {
  field: 'translationEphemeralName',
  value: 'translator',
  why: 'the hub ephemeral service name is `translator`; 404 still falls back to direct submit',
};

const SAFE_ABSENCE: Record<DeploymentId, Readonly<Record<string, SafeDefault>>> = {
  sandbox: {
    CORS_ORIGINS: CORS_SAFE,
    LIBRARY_SCAN_ON_BOOT: BOOT_SCAN_SAFE,
    OUTBOX_MAX_ATTEMPTS: OUTBOX_ATTEMPTS_SAFE,
    OUTBOX_RETRY_BASE_MS: OUTBOX_BASE_SAFE,
    OUTBOX_RETRY_MAX_MS: OUTBOX_MAX_SAFE,
    TORRENT_RECONCILE_MIN_AGE_SECONDS: RECONCILE_WINDOW_SAFE,
    TORRENT_WATCHDOG_STALL_SECONDS: STALL_WINDOW_SAFE,
    // The sandbox sets TRANSLATION_JOB_TOKEN (sandbox-only literal) and TRANSLATION_EPHEMERAL_NAME
    // explicitly: the api and translator must agree on the callback token to complete a job.
    TRANSLATION_HEARTBEAT_MS: TRANSLATION_HEARTBEAT_SAFE,
    TRANSLATION_LEASE_TTL_MS: TRANSLATION_LEASE_TTL_SAFE,
  },
  production: {
    CORS_ORIGINS: CORS_SAFE,
    HUB_LOGS_TOKEN: HUB_LOGS_SAFE,
    LIBRARY_SCAN_ON_BOOT: BOOT_SCAN_SAFE,
    OUTBOX_MAX_ATTEMPTS: OUTBOX_ATTEMPTS_SAFE,
    OUTBOX_RETRY_BASE_MS: OUTBOX_BASE_SAFE,
    OUTBOX_RETRY_MAX_MS: OUTBOX_MAX_SAFE,
    TORRENT_RECONCILE_MIN_AGE_SECONDS: RECONCILE_WINDOW_SAFE,
    TORRENT_WATCHDOG_STALL_SECONDS: STALL_WINDOW_SAFE,
    TRANSLATION_EPHEMERAL_NAME: TRANSLATION_EPHEMERAL_NAME_SAFE,
    TRANSLATION_HEARTBEAT_MS: TRANSLATION_HEARTBEAT_SAFE,
    TRANSLATION_JOB_TOKEN: TRANSLATION_JOB_TOKEN_SAFE,
    TRANSLATION_LEASE_TTL_MS: TRANSLATION_LEASE_TTL_SAFE,
    // Opt-in and documented, never enabled by the stack that ships: the media server has no library
    // pointed at it, so a value here would only create names nothing reads.
    MEDIA_LINKS_DIR: MEDIA_LINKS_SAFE,
    TRANSLATOR_URL: {
      field: 'translatorUrl',
      value: 'http://translator:8080',
      why: 'never set for the anime service, but the default is exact: docker-compose.translator.yml names the service `translator` on media_net, and a translator that is down only leaves descriptionPt null',
    },
  },
};

/**
 * Keys whose absence one of the specific rules judges (with the consequence), so the coverage rule
 * does not report the same absence twice.
 */
const OWNED_BY_SPECIFIC_RULE = new Map<string, Rule>([
  ['ANIME_INPLACE', 'in-place'],
  ['PLAYER_ENABLED', 'player'],
  ['PLAYER_URL', 'player-origin'],
  ['PLAYER_INTERNAL_URL', 'player-origin'],
]);

/** Keys a deployment hands the api container that the api never reads, each with its consumer. */
const ALLOWED_UNREAD: Record<DeploymentId, readonly string[]> = {
  // Read by scripts/check-player-contract.sh from the same .env, never by the api.
  sandbox: ['PLAYER_CONTRACT_MIN'],
  production: [],
};

/** The alias map, per deployment: container key → the name compose actually interpolates. */
const ALIASES: Record<DeploymentId, Readonly<Record<string, string>>> = {
  sandbox: {
    LOG_LEVEL: 'API_LOG_LEVEL',
    PLAYER_URL: 'PLAYER_PUBLIC_URL',
  },
  production: {
    DB_CLIENT: 'ANIME_DB_CLIENT',
    DB_URL: 'ANIME_DB_URL',
    HUB_URL: 'ANIME_HUB_URL',
    IMPORT_MODE: 'ANIME_IMPORT_MODE',
    LOG_LEVEL: 'ANIME_LOG_LEVEL',
    // `PLAYER_URL` is the public origin; `PLAYER_PUBLIC_URL` is the name the operator sets, so the
    // same key can move between a stack that publishes the player port and one that fronts it.
    PLAYER_URL: 'PLAYER_PUBLIC_URL',
    TORRENT_WATCHDOG: 'ANIME_TORRENT_WATCHDOG',
    TORRENT_WATCHDOG_MIN_AGE_SECONDS: 'ANIME_TORRENT_WATCHDOG_MIN_AGE_SECONDS',
    TORRENT_WATCHDOG_STRIKES: 'ANIME_TORRENT_WATCHDOG_STRIKES',
    TORRENT_WATCHDOG_MAX_SWAPS: 'ANIME_TORRENT_WATCHDOG_MAX_SWAPS',
    TORRENT_WATCHDOG_PROBE_TIMEOUT_MS: 'ANIME_TORRENT_WATCHDOG_PROBE_TIMEOUT_MS',
  },
};

const hits = (deployment: Deployment, key: string): number =>
  (deployment.consumers.match(new RegExp(`\\b${key}\\b`, 'g')) ?? []).length;

const derivedAliases = (deployment: Deployment): Record<string, string> => {
  const aliases: Record<string, string> = {};
  for (const [target, entry] of deployment.api) {
    if (entry.source !== null && entry.source !== target) aliases[target] = entry.source;
  }
  return aliases;
};

const coveredFindings = (deployment: Deployment): Finding[] =>
  CONFIG_KEYS.filter(
    (key) =>
      !deployment.api.has(key) &&
      !OWNED_BY_SPECIFIC_RULE.has(key) &&
      SAFE_ABSENCE[deployment.id][key] === undefined,
  ).map((key) => ({
    deployment: deployment.id,
    rule: 'covered',
    key,
    note: `${key} is read by loadConfig and neither set for ${deployment.id} nor listed as a safe default`,
  }));

/**
 * In-place is one decision made in two places: the api builds `dir` from it, the client decides
 * where the bytes land. A deployment that hands it to the downloader and not to the api leaves the
 * api producing in-place paths for a client that is writing somewhere else.
 */
const inPlaceFindings = (deployment: Deployment): Finding[] => {
  const downloader = deployment.downloader.get('ANIME_INPLACE');
  const api = deployment.api.get('ANIME_INPLACE');
  if (downloader === undefined) return [];
  if (api === undefined) {
    return [
      {
        deployment: deployment.id,
        rule: 'in-place',
        key: 'ANIME_INPLACE',
        note: `the downloader takes ${downloader.raw} and the api takes nothing (loadConfig default ${CODE_DEFAULTS.inPlace ? '1' : '0'})`,
      },
    ];
  }
  // Source *and* fallback: a literal on one side and a knob on the other diverge as soon as the
  // knob moves, which is the same split one indirection later.
  const expression = (entry: EnvEntry): string =>
    `${entry.source ?? entry.raw}|${entry.fallback ?? ''}`;
  return expression(api) === expression(downloader)
    ? []
    : [
        {
          deployment: deployment.id,
          rule: 'in-place',
          key: 'ANIME_INPLACE',
          note: `api reads ${api.raw}, downloader reads ${downloader.raw}`,
        },
      ];
};

/**
 * A template that documents a knob no container receives is worse than no knob: the operator sets
 * it, sees nothing change, and the deployment keeps behaving the other way.
 */
const inertKnobFindings = (deployment: Deployment): Finding[] => {
  const template = deployment.template;
  if (template === null) return [];
  const documented = template.set.has('ANIME_INPLACE') || template.commented.has('ANIME_INPLACE');
  const delivered =
    deployment.api.has('ANIME_INPLACE') || deployment.downloader.has('ANIME_INPLACE');
  return documented && !delivered
    ? [
        {
          deployment: deployment.id,
          rule: 'inert-knob',
          key: 'ANIME_INPLACE',
          note: 'the template documents ANIME_INPLACE=0 as the way back to download-then-copy; no service receives it',
        },
      ]
    : [];
};

/** The player exists (its compose file declares the service) ⇒ the playback routes must answer. */
const playerFindings = (deployment: Deployment): Finding[] => {
  if (deployment.player === null) return [];
  const enabled = deployment.api.get('PLAYER_ENABLED');
  if (enabled?.raw === '1') return [];
  return [
    {
      deployment: deployment.id,
      rule: 'player',
      key: 'PLAYER_ENABLED',
      note: `a player service exists and the api sets ${enabled === undefined ? 'nothing (loadConfig default 0)' : enabled.raw}`,
    },
  ];
};

/**
 * The two player origins are one decision each, and swapping them is silent.
 *
 * `PLAYER_URL` is the PUBLIC origin: the api hands it to the web, which puts it in an iframe/new tab,
 * so it must be the ingress the browser can resolve (`player.localhost`, `player.<LAN_DOMAIN>`).
 * `PLAYER_INTERNAL_URL` is what the api calls from inside `media_net` (`http://player:8080`). A
 * compose that sets neither reproduces `player_url_unset` on every playback answer — and nothing
 * else notices, because the overlay still declares the player service. One that points `PLAYER_URL`
 * at the service name (or copies the internal value into it) hands the web an address only the
 * compose network resolves, and the iframe never loads.
 */
const PLAYER_ORIGINS = ['PLAYER_URL', 'PLAYER_INTERNAL_URL'] as const;

/**
 * The value a deployment lands on: the literal, or the `${NAME:-default}` fallback. `null` when the
 * shell has to supply it (`${NAME}` with no default) — a `.env` value this spec cannot see.
 */
const effectiveValue = (entry: EnvEntry): string | null =>
  entry.source === null ? entry.raw : entry.fallback;

/** Host of an absolute URL, or `null` when the value does not parse. */
const hostOf = (value: string): string | null => {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
};

/** A host with no dot is a compose service name: resolvable on media_net, never by a browser. */
const serviceAddress = (host: string): boolean => !host.includes('.') && host !== 'localhost';

const playerOriginFindings = (deployment: Deployment): Finding[] => {
  const findings: Finding[] = [];
  for (const key of PLAYER_ORIGINS) {
    if (!deployment.api.has(key)) {
      findings.push({
        deployment: deployment.id,
        rule: 'player-origin',
        key,
        note: `loadConfig reads ${key} and ${deployment.id} never sets it for the api`,
      });
    }
  }
  if (findings.length > 0) return findings;
  const publicEntry = deployment.api.get('PLAYER_URL');
  const internalEntry = deployment.api.get('PLAYER_INTERNAL_URL');
  if (publicEntry === undefined || internalEntry === undefined) return findings;
  const publicValue = effectiveValue(publicEntry);
  const internalValue = effectiveValue(internalEntry);
  if (publicValue === null) return findings;
  const host = hostOf(publicValue);
  if (host !== null && serviceAddress(host)) {
    return [
      {
        deployment: deployment.id,
        rule: 'player-origin',
        key: 'PLAYER_URL',
        note: `PLAYER_URL is ${publicValue}: a bare service name resolves on media_net only, so the browser never loads it — the public origin is the ingress (player.localhost / player.<LAN_DOMAIN>)`,
      },
    ];
  }
  const trim = (value: string): string => value.replace(/\/+$/, '');
  if (internalValue !== null && trim(publicValue) === trim(internalValue)) {
    return [
      {
        deployment: deployment.id,
        rule: 'player-origin',
        key: 'PLAYER_URL',
        note: `PLAYER_URL and PLAYER_INTERNAL_URL are both ${publicValue}: the public origin is the ingress, the internal one the address the api calls`,
      },
    ];
  }
  return findings;
};

/** An alias whose source the deployment never sets can only ever deliver the compose fallback. */
const aliasSeedFindings = (deployment: Deployment): Finding[] =>
  Object.entries(derivedAliases(deployment))
    .filter(([, source]) => !deployment.plumbed.has(source))
    .map(([target, source]) => ({
      deployment: deployment.id,
      rule: 'alias-seed',
      key: source,
      note: `compose feeds ${target} from ${source}, and ${deployment.id} neither sets it nor writes it into its .env`,
    }));

const deadKeyFindings = (deployment: Deployment): Finding[] => {
  const template = deployment.template;
  if (template === null) return [];
  return [...template.set.keys()]
    .filter((key) => hits(deployment, key) === 0)
    .map((key) => ({
      deployment: deployment.id,
      rule: 'dead-key',
      key,
      note: `${key} is set in ${template.path} and no compose, script or source file reads it`,
    }));
};

const unreadFindings = (deployment: Deployment): Finding[] =>
  [...deployment.api.keys()]
    .filter(
      (key) =>
        !CONFIG_KEYS.includes(key) &&
        !(USE_SITE_KEYS as readonly string[]).includes(key) &&
        !ALLOWED_UNREAD[deployment.id].includes(key),
    )
    .map((key) => ({
      deployment: deployment.id,
      rule: 'unread',
      key,
      note: `${deployment.id} hands ${key} to the api container and no code reads it`,
    }));

const findingsOf = (deployment: Deployment): Finding[] => [
  ...coveredFindings(deployment),
  ...inPlaceFindings(deployment),
  ...inertKnobFindings(deployment),
  ...playerFindings(deployment),
  ...playerOriginFindings(deployment),
  ...aliasSeedFindings(deployment),
  ...deadKeyFindings(deployment),
  ...unreadFindings(deployment),
];

/**
 * The splits that exist today, one id each. These are pins, not passes: every entry is a deployment
 * booting on a value it did not intend. Closing one means deleting its line, which is why the
 * "closed" test at the bottom fails when an entry stops reproducing.
 *
 * Closed and now held by a rule instead of a pin — deleting the wiring, not this list, is what
 * fails: `PLAYER_ENABLED` in production (`playerFindings`), `ANIME_INPLACE` in both deployments
 * (`inPlaceFindings`, which compares the api's expression with the downloader's) and
 * `MEDIA_LINKS_DIR` in the sandbox (`coveredFindings`, since it is no longer a safe absence).
 */
const KNOWN_SPLITS: readonly string[] = [
  // sandbox — WEB_BIND is declared next to WEB_PORT but only WEB_PORT is read (sandbox-up.sh);
  // nothing binds a web service, because the api is the single ingress.
  'sandbox/dead-key/WEB_BIND',

  // production — the api's aliases. `setup.sh` seeds ANIME_IMPORT_MODE and ANIME_INPLACE into the
  // generated .env, but these seven sources exist only inside docker-compose.anime.yml: a deploy
  // from .env.example cannot discover or change them, and the target silently keeps the compose
  // fallback (equal to the code default today, so this is a hidden knob, not a wrong value).
  'production/alias-seed/ANIME_HUB_URL',
  'production/alias-seed/ANIME_LOG_LEVEL',
  'production/alias-seed/ANIME_TORRENT_WATCHDOG',
  'production/alias-seed/ANIME_TORRENT_WATCHDOG_MIN_AGE_SECONDS',
  'production/alias-seed/ANIME_TORRENT_WATCHDOG_STRIKES',
  'production/alias-seed/ANIME_TORRENT_WATCHDOG_MAX_SWAPS',
  'production/alias-seed/ANIME_TORRENT_WATCHDOG_PROBE_TIMEOUT_MS',
];

const pinned = new Set(KNOWN_SPLITS);
const unpinned = (findings: readonly Finding[]): string[] =>
  findings
    .filter((finding) => !pinned.has(idOf(finding)))
    .map((finding) => `${idOf(finding)} — ${finding.note}`);

// ---------------------------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------------------------
describe('the reader', () => {
  it('splits the sandbox compose into services and their environment', () => {
    expect(SANDBOX.api.size).toBeGreaterThanOrEqual(20);
    expect(SANDBOX.api.get('API_PORT')?.raw).toBe('8481');
    expect(SANDBOX.api.get('PLAYER_ENABLED')?.raw).toBe('1');
    expect(SANDBOX.downloader.get('HUB_INGEST_URL')?.fallback).toContain('/ingest?origem=');
    expect(SANDBOX.api.get('HUB_LOGS_TOKEN')).toEqual({
      raw: '${HUB_LOGS_TOKEN:-}',
      source: 'HUB_LOGS_TOKEN',
      fallback: '',
    });
    expect(SANDBOX.template?.set.get('HUB_LOGS_TOKEN')).toBe('');
  });

  it('reads the `:?` guard as a reference with no fallback', () => {
    expect(SANDBOX.player?.get('PLAYER_TOKEN')).toEqual({
      raw: '${PLAYER_TOKEN:?defina PLAYER_TOKEN no .env}',
      source: 'PLAYER_TOKEN',
      fallback: null,
    });
  });

  it('shares the translation callback token between the sandbox api and translator', () => {
    const compose = parseCompose(readFileSync(join(SANDBOX_DIR, 'docker-compose.yml'), 'utf8'));
    const translator = compose.get('translator');
    expect(translator, 'sandbox: no translator service').toBeDefined();
    expect(SANDBOX.api.get('TRANSLATION_JOB_TOKEN')).toEqual({
      raw: '${TRANSLATION_JOB_TOKEN:-sandbox-translation-token}',
      source: 'TRANSLATION_JOB_TOKEN',
      fallback: 'sandbox-translation-token',
    });
    expect(translator?.get('TRANSLATION_JOB_TOKEN')).toEqual(
      SANDBOX.api.get('TRANSLATION_JOB_TOKEN'),
    );
    expect(translator?.get('ANIDECK_CALLBACK_URL')?.raw).toBe(
      'http://api:8481/api/v1/events/translation-job',
    );
    expect(translator?.get('TRANSLATOR_SCRATCH_DIR')?.raw).toBe('/work');
    expect(SANDBOX.api.get('TRANSLATION_EPHEMERAL_NAME')?.raw).toBe('translator');
    expect(SANDBOX.api.get('TRANSLATOR_URL')?.raw).toBe('http://translator:8080');
    expect(SANDBOX.player?.get('TRANSLATOR_URL')).toEqual({
      raw: '${PLAYER_TRANSLATOR_URL:-http://api:8481/api/v1/translator}',
      source: 'PLAYER_TRANSLATOR_URL',
      fallback: 'http://api:8481/api/v1/translator',
    });
  });

  it('tells an alias from a self-reference', () => {
    // `TORRENT_WATCHDOG: ${TORRENT_WATCHDOG:-1}` names the same variable: a default, not an alias.
    expect(SANDBOX.api.get('TORRENT_WATCHDOG')?.source).toBe('TORRENT_WATCHDOG');
    expect(derivedAliases(SANDBOX)).not.toHaveProperty('TORRENT_WATCHDOG');
    expect(derivedAliases(SANDBOX).LOG_LEVEL).toBe('API_LOG_LEVEL');
  });
});

if (PRODUCTION !== null) {
  describe('the production reader', () => {
    it('reads the list form and the ANIME_-prefixed aliases', () => {
      expect(PRODUCTION.downloader.get('ANIME_INPLACE')).toEqual({
        raw: '${ANIME_INPLACE:-0}',
        source: 'ANIME_INPLACE',
        fallback: '0',
      });
      expect(PRODUCTION.api.get('IMPORT_MODE')?.source).toBe('ANIME_IMPORT_MODE');
      expect(PRODUCTION.player).not.toBeNull();
    });
  });
}

describe('the census', () => {
  it('counts every variable the api reads, and where it reads it', () => {
    // 35 through loadConfig (the env table plus CORS_ORIGINS, read in env.ts, and ANIME_INDEXERS)…
    expect(CONFIG_KEYS).toHaveLength(36);
    expect(CONFIG_KEYS).toEqual(
      expect.arrayContaining([
        'ANIME_INPLACE',
        'ANIME_INDEXERS',
        'CORS_ORIGINS',
        'HUB_LOGS_TOKEN',
        'MEDIA_LINKS_DIR',
        'OUTBOX_MAX_ATTEMPTS',
        'OUTBOX_RETRY_BASE_MS',
        'OUTBOX_RETRY_MAX_MS',
        'PLAYER_ENABLED',
        'PLAYER_TOKEN',
        'TRANSLATION_EPHEMERAL_NAME',
        'TRANSLATION_HEARTBEAT_MS',
        'TRANSLATION_JOB_TOKEN',
        'TRANSLATION_LEASE_TTL_MS',
        'TORRENT_RECONCILE_MIN_AGE_SECONDS',
        'TORRENT_WATCHDOG_PROBE_TIMEOUT_MS',
      ]),
    );
    // …and seven at their use site.
    expect(USE_SITE_KEYS).toHaveLength(7);
    for (const key of USE_SITE_KEYS) expect(CONFIG_KEYS).not.toContain(key);
  });

  it('classifies every direct process.env read in the api', () => {
    const classified = new Set<string>([...CONFIG_KEYS, ...USE_SITE_KEYS]);
    expect(useSiteReads().filter((key) => !classified.has(key))).toEqual([]);
    for (const key of USE_SITE_KEYS) expect(useSiteReads()).toContain(key);
  });
});

for (const deployment of DEPLOYMENTS) {
  describe(`${deployment.id}`, () => {
    it('gives every loadConfig key a value or a provably safe default', () => {
      expect(unpinned(coveredFindings(deployment))).toEqual([]);
    });

    it('pins the safe-default table to the defaults loadConfig applies', () => {
      for (const [key, safe] of Object.entries(SAFE_ABSENCE[deployment.id])) {
        expect(deployment.api.has(key), `${key} is set for ${deployment.id}`).toBe(false);
        expect(CODE_DEFAULTS[safe.field], `${key}: ${safe.why}`).toEqual(safe.value);
      }
    });

    it('defaults the watchdog min age to the code default', () => {
      const entry = deployment.api.get('TORRENT_WATCHDOG_MIN_AGE_SECONDS');
      expect(entry, `${deployment.id} sets TORRENT_WATCHDOG_MIN_AGE_SECONDS`).toBeDefined();
      expect(Number(effectiveValue(entry!))).toBe(CODE_DEFAULTS.torrentWatchdogMinAgeSeconds);
    });

    it('hands ANIME_INPLACE to the api wherever it changes the downloader', () => {
      expect(unpinned(inPlaceFindings(deployment))).toEqual([]);
    });

    it('does not document a knob no container receives', () => {
      expect(unpinned(inertKnobFindings(deployment))).toEqual([]);
    });

    it('enables playback wherever the deployment runs a player', () => {
      expect(unpinned(playerFindings(deployment))).toEqual([]);
    });

    it('hands the api both player origins, the public one on the ingress', () => {
      expect(unpinned(playerOriginFindings(deployment))).toEqual([]);
    });

    it('declares every alias compose uses, and only those', () => {
      expect(derivedAliases(deployment)).toEqual(ALIASES[deployment.id]);
    });

    it('seeds each alias source where its target is consumed', () => {
      expect(unpinned(aliasSeedFindings(deployment))).toEqual([]);
    });

    it('does not set a variable nothing consumes', () => {
      expect(unpinned(deadKeyFindings(deployment))).toEqual([]);
    });

    it('hands the api container only keys the api reads', () => {
      expect(unpinned(unreadFindings(deployment))).toEqual([]);
      for (const key of ALLOWED_UNREAD[deployment.id]) {
        expect(hits(deployment, key), `${key} has no consumer`).toBeGreaterThan(0);
      }
    });
  });
}

describe('the ratchet', () => {
  it('keeps no pin for a split that no longer reproduces', () => {
    const present = new Set(DEPLOYMENTS.map((deployment) => deployment.id));
    const live = new Set(DEPLOYMENTS.flatMap((deployment) => findingsOf(deployment).map(idOf)));
    expect(
      KNOWN_SPLITS.filter(
        (pin) => present.has(pin.split('/')[0] as DeploymentId) && !live.has(pin),
      ),
    ).toEqual([]);
  });
});
