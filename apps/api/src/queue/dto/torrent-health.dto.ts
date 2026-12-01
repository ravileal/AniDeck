/**
 * Browser-facing shape of the hub's `torrent-health` answer (T28.3).
 *
 * The command (T28.2) speaks snake_case on stdout; the api boundary is camelCase like every other
 * DTO. The translation lives in one pure function so a malformed probe is dropped once, before it
 * can drive a swap: a row must never be dropped because a field was missing and a default read as
 * "zero peers".
 *
 * The required subset is exactly the facts the watchdog reasons about and the screen shows. The
 * command may carry more (`event`, `info_hash`, `name`, `eta_seconds`, …); unknown keys are
 * ignored, unknown verdicts are refused (`null`), and `-1` trackers stay `-1` — "the tracker never
 * answered" is not "zero seeds" (the same distinction T23.1 makes for feed seeders).
 */

export const TORRENT_HEALTH_VERDICTS = [
  'healthy',
  'no_peers',
  'idle',
  'complete',
  'stopped',
  'missing',
] as const;

export type TorrentHealthVerdict = (typeof TORRENT_HEALTH_VERDICTS)[number];

/** Verdicts that accuse the torrent on their own, whatever the percentage (T28.3). */
export const BAD_TORRENT_HEALTH_VERDICTS = ['no_peers', 'idle', 'missing'] as const;

/** A bad verdict that can name a swap reason: the three above plus an incomplete `stopped`. */
export type BadTorrentHealthVerdict = (typeof BAD_TORRENT_HEALTH_VERDICTS)[number] | 'stopped';

/**
 * The threshold `stopped` has to reach to be healthy (T39).
 *
 * A torrent is left paused on purpose when the add command gave up waiting for metadata
 * (`executor/scripts/transmission-add.sh`, T31.2), and the client reports that exactly like a user
 * pause: `status 0` / `stopped`. A paused and incomplete torrent downloads nothing, so it is never
 * health; a paused complete one already finished and the command says `complete`.
 */
const COMPLETE_PERCENT = 100;

const isAlwaysBadTorrentHealthVerdict = (
  value: unknown,
): value is (typeof BAD_TORRENT_HEALTH_VERDICTS)[number] =>
  typeof value === 'string' && (BAD_TORRENT_HEALTH_VERDICTS as readonly string[]).includes(value);

/**
 * The one predicate that decides whether a probe accuses the torrent (T28.3, T39).
 *
 * It takes the whole verdict rather than the verdict string because `stopped` needs `percent`:
 * healthy only when the download is complete, a failure otherwise. That is the fix for the row that
 * stayed `published` for eight days while every tick read `stopped` as good and zeroed its strikes.
 */
export const isBadHealth = (
  health: TorrentHealth,
): health is TorrentHealth & { verdict: BadTorrentHealthVerdict } => {
  if (isAlwaysBadTorrentHealthVerdict(health.verdict)) return true;
  return health.verdict === 'stopped' && health.percent < COMPLETE_PERCENT;
};

export const isTorrentHealthVerdict = (value: unknown): value is TorrentHealthVerdict =>
  typeof value === 'string' && (TORRENT_HEALTH_VERDICTS as readonly string[]).includes(value);

/** One tracker row as `trackerStats` reports it; `seeds`/`leechers` are `-1` when unknown. */
export interface TorrentHealthTracker {
  host: string;
  announce: string;
  /** `-1` when the tracker never answered; kept verbatim, never clamped to 0. */
  seeds: number;
  leechers: number;
  lastAnnounceAt: string | null;
}

export interface TorrentHealth {
  verdict: TorrentHealthVerdict;
  found: boolean;
  /** Peers actually connected, not peers the tracker claims to know. */
  peersConnected: number;
  status: number;
  statusName: string;
  percent: number;
  rateDownload: number;
  ageSeconds: number;
  idleSeconds: number;
  trackers: TorrentHealthTracker[];
  /** One short human sentence, the same words the UI shows. */
  reason: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const trackerOf = (value: unknown): TorrentHealthTracker | null => {
  if (!isRecord(value)) return null;
  const seeds = finiteNumber(value.seeds);
  const leechers = finiteNumber(value.leechers);
  if (seeds === null || leechers === null) return null;

  return {
    host: typeof value.host === 'string' ? value.host : '',
    announce: typeof value.announce === 'string' ? value.announce : '',
    seeds,
    leechers,
    lastAnnounceAt: typeof value.last_announce_at === 'string' ? value.last_announce_at : null,
  };
};

/** The six numeric facts, or `null` when any of them is missing or mistyped. */
type HealthNumbers = Pick<
  TorrentHealth,
  'peersConnected' | 'status' | 'percent' | 'rateDownload' | 'ageSeconds' | 'idleSeconds'
>;

const healthNumbers = (payload: Record<string, unknown>): HealthNumbers | null => {
  const peersConnected = finiteNumber(payload.peers_connected);
  const status = finiteNumber(payload.status);
  const percent = finiteNumber(payload.percent);
  const rateDownload = finiteNumber(payload.rate_download);
  const ageSeconds = finiteNumber(payload.age_seconds);
  const idleSeconds = finiteNumber(payload.idle_seconds);
  if (
    peersConnected === null ||
    status === null ||
    percent === null ||
    rateDownload === null ||
    ageSeconds === null ||
    idleSeconds === null
  ) {
    return null;
  }
  return { peersConnected, status, percent, rateDownload, ageSeconds, idleSeconds };
};

/** Validates one `torrent-health` stdout document; `null` when a field the watchdog reads is bad. */
export const toTorrentHealth = (payload: unknown): TorrentHealth | null => {
  if (!isRecord(payload)) return null;
  const verdict = payload.verdict;
  if (!isTorrentHealthVerdict(verdict)) return null;
  if (typeof payload.found !== 'boolean') return null;
  if (typeof payload.status_name !== 'string') return null;
  if (typeof payload.reason !== 'string') return null;
  const numbers = healthNumbers(payload);
  if (numbers === null) return null;
  if (!Array.isArray(payload.trackers)) return null;
  const trackers: TorrentHealthTracker[] = [];
  for (const entry of payload.trackers) {
    const tracker = trackerOf(entry);
    if (tracker === null) return null;
    trackers.push(tracker);
  }
  return {
    verdict,
    found: payload.found,
    ...numbers,
    statusName: payload.status_name,
    trackers,
    reason: payload.reason,
  };
};

/**
 * Reads back the camelCase snapshot `queue_items.health_details` stores. It is the same validator
 * over an ordinary object (the stored JSON), so the history endpoint cannot show a snapshot the
 * probe would have refused.
 */
export const parseTorrentHealthSnapshot = (value: unknown): TorrentHealth | null => {
  if (!isRecord(value)) return null;
  const trackers = value.trackers;
  return toTorrentHealth({
    verdict: value.verdict,
    found: value.found,
    peers_connected: value.peersConnected,
    status: value.status,
    status_name: value.statusName,
    percent: value.percent,
    rate_download: value.rateDownload,
    age_seconds: value.ageSeconds,
    idle_seconds: value.idleSeconds,
    trackers: Array.isArray(trackers)
      ? trackers.map((entry) =>
          isRecord(entry)
            ? {
                host: entry.host,
                announce: entry.announce,
                seeds: entry.seeds,
                leechers: entry.leechers,
                last_announce_at: entry.lastAnnounceAt,
              }
            : entry,
        )
      : trackers,
    reason: value.reason,
  });
};

/**
 * One `torrent-health` batch answer, keyed by the infohash the api asked about.
 *
 * The command probes a whole pass in one container (`info_hashes[]` → one `torrent-get`), so the
 * answer carries one entry per requested hash. `checkedAt` is the probe's own clock (informational
 * — the watchdog stamps the rows with the pass time), and `byHash` holds only the entries that
 * validated: a row whose hash is missing from the map keeps its strikes, exactly like a null
 * single-torrent answer did. `null` means the whole answer was unusable (no `torrents` array), which
 * is a failed probe, not a batch of bad verdicts.
 */
export interface TorrentHealthBatch {
  checkedAt: string | null;
  /** Key: normalised (trimmed, lower-case) infohash. */
  byHash: ReadonlyMap<string, TorrentHealth>;
}

const NORMALISED_HASH = /^[0-9a-f]{40}$/;

/**
 * Validates a `torrent-health` batch document. Each entry goes through `toTorrentHealth` on its own:
 * a malformed entry is dropped instead of failing the pass, because the other rows' verdicts are
 * still facts and a swap must never follow a guessed one. An entry that carries no usable
 * `info_hash` is dropped too — nothing could attribute it to a row.
 */
export const toTorrentHealthBatch = (payload: unknown): TorrentHealthBatch | null => {
  if (!isRecord(payload)) return null;
  if (!Array.isArray(payload.torrents)) return null;

  const byHash = new Map<string, TorrentHealth>();
  for (const entry of payload.torrents) {
    if (!isRecord(entry)) continue;
    const hash = normaliseHash(entry.info_hash);
    if (hash === null) continue;
    const health = toTorrentHealth(entry);
    if (health === null) continue;
    byHash.set(hash, health);
  }

  return {
    checkedAt: typeof payload.checked_at === 'string' ? payload.checked_at : null,
    byHash,
  };
};

/** The same key the command and the queue agree on: trimmed, lower-case, 40 hex. */
export const normaliseHash = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const hash = value.trim().toLowerCase();
  return NORMALISED_HASH.test(hash) ? hash : null;
};
