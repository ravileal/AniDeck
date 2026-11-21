import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';

/**
 * Domain types owned by the persistence layer (T1.1).
 *
 * Repositories speak these types only — never database rows. `packages/domain` (T1.2) builds the
 * queue state machine on top of the same vocabulary, so the state list is declared once, here,
 * matching docs/contracts.md `QueueItemDTO.state`.
 */

/**
 * Pipeline states from plan §4: the happy path in order, plus the three terminal escapes (`failed`,
 * `cancelled`) and the watchdog's `swapped` (T28.3). A cancelled item is terminal but does not
 * occupy the release, so `POST /queue` can grab that release again. A swapped item is terminal too:
 * the watchdog replaced it with the next candidate and blocked the dropped infohash.
 */
export const QUEUE_STATES = [
  'queued',
  'published',
  'downloading',
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
] as const;

export type QueueState = (typeof QUEUE_STATES)[number];

/** States that still occupy the release: `POST /api/v1/queue` is idempotent over these. */
export const ACTIVE_QUEUE_STATES = ['queued', 'published', 'downloading'] as const;

/**
 * States a queue item never leaves. `failed` climbs back only through an explicit retry
 * (`POST /queue/:id/retry`); `imported`, `cancelled` and `swapped` cannot move at all.
 */
export const TERMINAL_QUEUE_STATES = ['imported', 'failed', 'cancelled', 'swapped'] as const;

export const isQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (QUEUE_STATES as readonly string[]).includes(value);

export const isActiveQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (ACTIVE_QUEUE_STATES as readonly string[]).includes(value);

/** `importing` is neither terminal nor active for the grab idempotency; it is still not deletable. */
export const isTerminalQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (TERMINAL_QUEUE_STATES as readonly string[]).includes(value);

/**
 * Player preparation leg of a queue row (T71).
 *
 * The pipeline state above is about the download client; this is about the *player*: the moment a
 * submission grabbed a row, the player still has to accept the torrent and resolve a playback the
 * screen can open. That wait is what used to block `POST …/watch` past the client's budget.
 *
 * - `preparing` — the add is in flight (or the player is still waiting for metadata);
 * - `ready` — the player carries the torrent and a playback exists, so the bytes are on their way;
 * - `failed` — the add/playback did not work; `prepareError` carries the reason
 *   (`player_unavailable`, `magnet_unavailable`).
 *
 * `null` is "this row never went through a submission": a bulk grab is downloaded by the stack's
 * own client and never claims anything about the player.
 */
export const PREPARE_STATES = ['preparing', 'ready', 'failed'] as const;

export type PrepareState = (typeof PREPARE_STATES)[number];

export const isPrepareState = (value: unknown): value is PrepareState =>
  typeof value === 'string' && (PREPARE_STATES as readonly string[]).includes(value);

/**
 * Phases the screens read (T71): the pipeline state with the preparation leg folded in.
 *
 * `queued → preparing → downloading → importing → imported`, plus `failed` (with a reason),
 * `cancelled` and `swapped`. A row the download client already moved on from answers its own state:
 * once the bytes are being fetched by the stack, the player's preparation is no longer the story.
 */
export const QUEUE_PHASES = [
  'queued',
  'preparing',
  'downloading',
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
] as const;

export type QueuePhase = (typeof QUEUE_PHASES)[number];

/**
 * The phase of one row: preparation decides while the pipeline is still at its first two states,
 * and the state itself answers from `downloading` on.
 */
export const queuePhaseOf = (
  state: QueueState,
  prepare: PrepareState | null | undefined,
): QueuePhase => {
  if (state !== 'queued' && state !== 'published') return state;
  if (prepare === 'preparing') return 'preparing';
  if (prepare === 'failed') return 'failed';
  if (prepare === 'ready') return 'downloading';
  // Both `queued` and `published` are "waiting for the download to start" on screen.
  return 'queued';
};

/** Scoring verdicts from contracts `ReleaseDTO.verdict`. */
export const RELEASE_VERDICTS = ['accepted', 'rejected', 'unsure'] as const;

export type ReleaseVerdict = (typeof RELEASE_VERDICTS)[number];

export const isReleaseVerdict = (value: unknown): value is ReleaseVerdict =>
  typeof value === 'string' && (RELEASE_VERDICTS as readonly string[]).includes(value);

/**
 * Parsed release metadata (`releases.parsed`). The concrete shape belongs to the parser (T3.3);
 * the repository only guarantees it round-trips as JSON, so it is intentionally opaque here.
 */
export type ParsedReleaseData = Record<string, unknown>;

export interface Series {
  id: number;
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: string[];
  format: string;
  year: number | null;
  episodesTotal: number | null;
  rootFolder: string;
  monitored: boolean;
  /** Queue the best release of every missing episode when the series is added (T9.18). */
  autoDownload: boolean;
  coverImage: string | null;
  /**
   * AniList `bannerImage` (T37 F5): the wide artwork the TV series page paints behind the title.
   * `null` when AniList has none, and for a row created before the column existed — the airing scan
   * fills it on the next refresh that reads the entry. Optional only so a hand-built fixture written
   * before the column existed stays valid; the repository always answers a value (or `null`).
   */
  bannerImage?: string | null;
  /**
   * AniList `genres` in AniList's own order (genre chips on the TV series page). Optional only so a
   * hand-built fixture written before the column existed stays valid; the repository always answers
   * an array (`[]` for a row written before the migration).
   */
  genres?: string[];
  /**
   * Studio names, main studio first — the TV screen prints `studios[0]` as "the studio". Same
   * optionality rule as `genres`.
   */
  studios?: string[];
  /** AniList `averageScore` 0–100; `null` for an unrated entry or a row older than the column. */
  averageScore?: number | null;
  /**
   * AniList `description` normalised to plain text (tags stripped, whitespace collapsed, capped).
   * `null` for an entry with no synopsis and for a row written before the column existed. Optional
   * only so a hand-built fixture written before the column stays valid, like `bannerImage`.
   */
  description?: string | null;
  /**
   * The same synopsis in pt-BR, produced by the stack's translator (T41). `null` while no
   * translation exists — the DTO then serves `description`, the original. Never substituted for
   * `description`: the original is preserved so a translation can always be redone or compared.
   */
  descriptionPt?: string | null;
  /** When `descriptionPt` was produced, ISO-8601 UTC; `null` exactly while there is no translation. */
  descriptionTranslatedAt?: string | null;
  /**
   * The season of the franchise this item is (task T9.15): `1` for an entry with no AniList
   * prequel, `2` for its sequel, etc. Episodes, search and coverage are scoped to it.
   */
  seasonIndex: number;
  /** Persisted scoring profile (T9.11); `null` means the scorer uses the defaults. */
  scoreProfile: SeriesScoreProfile | null;
  /**
   * AniList `status` verbatim (T10.1): `RELEASING`, `FINISHED`, `NOT_YET_RELEASED`, `CANCELLED`,
   * `HIATUS`. `null` for a row created before the column existed.
   */
  airingStatus: string | null;
  /**
   * The first episode AniList reports as not yet aired (T10.1), or `null` when the status is not
   * `RELEASING` / no future episode is known. Derived, never user input.
   */
  nextEpisodeNumber: number | null;
  /** That episode's ISO-8601 UTC airing time; `null` exactly when `nextEpisodeNumber` is. */
  nextEpisodeAt: string | null;
  /** ISO-8601 UTC with milliseconds (contracts §HTTP conventions). */
  createdAt: string;
}

export interface NewSeries {
  anilistId: number;
  malId?: number | null;
  titleRomaji: string;
  titleEnglish?: string | null;
  titleNative?: string | null;
  synonyms?: string[];
  format: string;
  year?: number | null;
  episodesTotal?: number | null;
  rootFolder: string;
  monitored?: boolean;
  /** Defaults to `true` (the column default): the add queues the missing episodes (T9.18). */
  autoDownload?: boolean;
  coverImage?: string | null;
  /** AniList `bannerImage` (T37 F5); omitted stores `null`, exactly like `coverImage`. */
  bannerImage?: string | null;
  /** AniList `genres`; omitted stores `'[]'`. */
  genres?: string[];
  /** Studio names, main studio first; omitted stores `'[]'`. */
  studios?: string[];
  /** AniList `averageScore`; omitted stores `NULL` (unrated, never `0`). */
  averageScore?: number | null;
  /** Normalised AniList synopsis; omitted stores `NULL` (an entry with no synopsis). */
  description?: string | null;
  /** Pt-BR synopsis, when the add path already has one (T41); omitted stores `NULL`. */
  descriptionPt?: string | null;
  /** When `descriptionPt` was produced; omitted stores `NULL`. */
  descriptionTranslatedAt?: string | null;
  /** Resolved by `resolveSeasonIndex` at add time; the column default is `1`. */
  seasonIndex?: number;
  /**
   * Derived airing facts (T10.1), written by the add path and the scan — never by a request DTO.
   * Omitted means `null`: a row created before the columns existed stays honestly unknown.
   */
  airingStatus?: string | null;
  nextEpisodeNumber?: number | null;
  nextEpisodeAt?: string | null;
}

/**
 * The user-editable patch of a series. Deliberately narrower than `NewSeries`: the three airing
 * columns (T10.1) are derived facts written by `SeriesRepository.updateAiring`, so no PATCH path
 * can reach them.
 */
export interface SeriesUpdate {
  titleRomaji?: string;
  rootFolder?: string;
  monitored?: boolean;
  autoDownload?: boolean;
  /** `null` clears the stored profile (the reset path); omitted leaves it untouched. */
  scoreProfile?: SeriesScoreProfile | null;
  /** The identity fact is stable, but the column is patchable like every other scalar. */
  seasonIndex?: number;
}

/**
 * The three AniList appearance facts the TV series page reads (genre chips, main studio, score
 * badge). Written by the add path and by the metadata refresh — never patched by a request DTO.
 */
export interface SeriesMetadataFacts {
  /** AniList `genres`, AniList order, blanks dropped. `[]` means "AniList answered none". */
  genres: string[];
  /** Studio names, main studio first, deduped. */
  studios: string[];
  /** AniList `averageScore` 0–100, or `null` when the entry is unrated. */
  averageScore: number | null;
  /**
   * Normalised AniList synopsis, or `null` when the entry has none. Like the other facts this is
   * additive: `null`/empty never clears what the row already carries.
   */
  description?: string | null;
}

/**
 * The pt-BR synopsis pair (T41). `null` in both fields clears a stale translation; a value writes
 * the translation and the instant it was produced in one statement, so the two can never disagree.
 */
export interface DescriptionTranslation {
  descriptionPt: string | null;
  translatedAt: string | null;
}

export interface SeriesFilter {
  monitored?: boolean;
}

/**
 * How the file reached the library (docs/contracts.md §Import contract).
 *
 * `copy`/`hardlink` mean the importer placed it; `none` means it was already where it belongs — the
 * in-place import and the library scan, which only records what is on disk. Declared here instead of
 * importing `PlacementMethod` from the importer because persistence must not depend on the fs layer;
 * the two unions are kept in step by the compiler at the one place they meet (`ImporterService`).
 */
export type EpisodeFileMethod = 'copy' | 'hardlink' | 'none';

export interface EpisodeFile {
  id: number;
  episodeId: number;
  path: string;
  /** The torrent's own name for the file, when the row was imported by the api (T25.3). */
  sourcePath?: string | null;
  /** `null` for rows written before the column existed; nothing backfills it. */
  method?: EpisodeFileMethod | null;
  size: number;
  quality: string | null;
  releaseGroup: string | null;
  importedAt: string;
}

export interface NewEpisodeFile {
  episodeId: number;
  /** Where the importer put the file (the library path). */
  path: string;
  /** The name the torrent carries for that same file, relative to its download dir (T25.3). */
  sourcePath?: string | null;
  /** `none` when nothing was moved (in-place import, library scan); omitted keeps it unknown. */
  method?: EpisodeFileMethod | null;
  size: number;
  quality?: string | null;
  releaseGroup?: string | null;
  importedAt?: string;
}

export interface Episode {
  id: number;
  seriesId: number;
  season: number;
  number: number;
  title: string | null;
  airDate: string | null;
  monitored: boolean;
  hasFile: boolean;
  /**
   * The user's own "assistido" marker (T45). Independent of `hasFile` on purpose: an episode with
   * no file at all can still be watched, and the flag is never derived from a download.
   * Optional only so fixtures written before the column existed stay valid; the repository always
   * answers a boolean.
   */
  watched?: boolean;
  /** One file per episode today; the nullable shape matches `EpisodeDTO.file`. */
  file: EpisodeFile | null;
}

export interface NewEpisode {
  season?: number;
  number: number;
  title?: string | null;
  airDate?: string | null;
  monitored?: boolean;
}

export interface EpisodeFilter {
  season?: number;
  monitored?: boolean;
}

/**
 * Where playback of one episode stopped (T37 F5). Stored per episode, derived on read: `watched`
 * lives in the DTO, never in the row, so the 15% threshold can change without a migration.
 */
export interface EpisodeProgress {
  episodeId: number;
  /** Seconds already played, as the player reported them (fractional). */
  positionSeconds: number;
  /** Length of the file the player reported, in seconds; always `> 0` once stored. */
  durationSeconds: number;
  /** ISO-8601 UTC of the report that wrote the row. */
  updatedAt: string;
}

export interface NewEpisodeProgress {
  episodeId: number;
  positionSeconds: number;
  durationSeconds: number;
  /** Defaults to now; the player's report carries no clock of its own. */
  updatedAt?: string;
}

export interface Release {
  id: number;
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /**
   * The count the indexer reported, or `null` when its feed carries none (T23.1). `0` is a measured
   * dead torrent; `null` is unknown and is **not** dead.
   */
  seeders: number | null;
  category: string | null;
  parsed: ParsedReleaseData;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
  /** The feed's release date as ISO-8601 UTC, or `null` for a row persisted before T9.17. */
  publishedAt: string | null;
  fetchedAt: string;
}

export interface NewRelease {
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash?: string | null;
  size: number;
  /** Verbatim from the feed, `null` included: unknown is not zero (T23.1). */
  seeders?: number | null;
  category?: string | null;
  parsed?: ParsedReleaseData;
  score?: number;
  verdict?: ReleaseVerdict;
  rejectedReason?: string | null;
  reasons?: string[];
  /** Indexer-parsed feed date; the service converts the parsed `Date` to its ISO string. */
  publishedAt?: string | null;
  fetchedAt?: string;
}

/**
 * The repriced tuple of one stored row (T18.6). Deliberately narrower than `NewRelease`: the
 * reprice pass rewrites what a rule generation decides — `parsed`, `score`, `verdict`,
 * `rejected_reason` and `reasons` — and nothing the feed owns (title, seeders, size, category) or
 * the TTL/tiebreak clock (`fetched_at`).
 */
export interface ReleasePriceUpdate {
  id: number;
  parsed: ParsedReleaseData;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
}

export interface QueueItem {
  /** UUID; doubles as `download_id` in every hub event (contracts §DTOs). */
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  magnet: string | null;
  torrentUrl: string | null;
  infoHash: string | null;
  state: QueueState;
  attempts: number;
  lastError: string | null;
  /**
   * Episode numbers whose library file was deleted after this row imported them (T25.1).
   * Optional so an older fixture/hand-built row stays valid; the repository always answers `[]`.
   */
  removedEpisodes?: number[];
  /** When the torrent payload under the download dir was deleted from the queue (T25.1). */
  downloadRemovedAt?: string | null;
  /**
   * When the user paused this download (T43). It is not a state: the row keeps its in-flight state
   * and the marker is what the screen, the DTO and the watchdog read. `null` (or absent) means the
   * torrent was never paused, or was resumed.
   */
  pausedAt?: string | null;
  /**
   * Root download id of the watchdog's swap chain (T28.3). `null` on the root row; reads fall back
   * to `id`, so rows created before the column existed need no backfill.
   */
  chainId?: string | null;
  /** 0 for the root tornado; one more for every replacement the watchdog grabbed. */
  swapIndex?: number;
  /** Why **this** row replaced the previous torrent: `no_peers` | `idle` | `missing`. */
  swapReason?: string | null;
  /** Verdict of the last health probe (`TorrentHealth.verdict`), or `null` when never probed. */
  healthVerdict?: string | null;
  /** ISO-8601 instant of that probe. */
  healthCheckedAt?: string | null;
  /** Validated `TorrentHealth` snapshot of that probe, stored as JSON; `null` when never probed. */
  healthDetails?: Record<string, unknown> | null;
  /** Consecutive bad probes; reset to 0 by `healthy`/`complete`/`stopped` (T28.3). */
  strikes?: number;
  /**
   * Player preparation leg (T71): `preparing` while the player is accepting the torrent, `ready`
   * once it carries it with a resolved playback, `failed` with `prepareError` as the reason.
   * `null`/absent for a row no submission prepared.
   */
  prepareState?: PrepareState | null;
  /** Why the preparation failed, in the api's own vocabulary (`player_unavailable`, …). */
  prepareError?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One imported library file of a queue row, as the queue screen lists it (T26.1). */
export interface QueueFileInfo {
  /** Episode number the file belongs to, inside the row's own season. */
  episode: number;
  /** Absolute library path, as `episode_files.path` stores it. */
  path: string;
  size: number;
}

/**
 * One `subtitle.status` delivery the translator published for a file of a queue row (T26.1).
 *
 * Stored verbatim and keyed by `(download_id, file)`: a re-delivery of the same file updates the
 * row, because the hub retries and a translation of one file happens once. `status` stays a plain
 * string here — the api records what the translator said instead of rejecting a value it does not
 * know — and the DTO narrows it to the three the translator publishes.
 */
export interface QueueItemTranslation {
  downloadId: string;
  status: string;
  reason: string | null;
  file: string;
  /** ISO-8601 instant of the delivery, not of the translation. */
  at: string;
}

/** The episode an imported library file belongs to; the translation subscriber's lookup (T26.1). */
export interface ImportedFileEpisode {
  seriesId: number;
  season: number;
  number: number;
}

export interface QueueTransition {
  from: QueueState | null;
  to: QueueState;
  /** Hub event id that caused the transition (plan §4); null for the creation row. */
  eventId: number | null;
  at: string;
}

export interface QueueItemWithTransitions extends QueueItem {
  transitions: QueueTransition[];
}

/**
 * A queue row joined with the two things the UI needs to name it (T9.12): the series romaji title
 * and the release it came from. `release` is `null` only when `release_id` was nulled by
 * `ON DELETE SET NULL`; the series inner join cannot miss because the FK is `NOT NULL`.
 */
export interface QueueItemWithContext extends QueueItem {
  seriesTitle: string;
  release: Release | null;
}

export interface NewQueueItem {
  id?: string;
  seriesId: number;
  releaseId?: number | null;
  season?: number;
  episodes?: number[];
  magnet?: string | null;
  torrentUrl?: string | null;
  infoHash?: string | null;
  /** Defaults to `queued`; validated against the plan enum, invalid values persist nothing. */
  state?: QueueState;
  attempts?: number;
  /**
   * Player preparation leg (T71). A submission creates its row already `preparing`, so the phase the
   * 202 answers is the row's own value instead of a second write before the response.
   */
  prepareState?: PrepareState | null;
  /** Watchdog chain root (T28.3); omitted/null means this row is the root. */
  chainId?: string | null;
  /** Defaults to 0; the swap service writes the previous row's index + 1. */
  swapIndex?: number;
  /** Set only on a row the watchdog grabbed to replace a dead torrent. */
  swapReason?: string | null;
}

/** One replacement the watchdog performed for an episode chain (T28.3). */
export interface DownloadSwap {
  id: string;
  /** The queue row that was dropped. */
  downloadId: string;
  /** The row that replaced it; `null` when no candidate could be grabbed. */
  nextDownloadId: string | null;
  seriesId: number;
  /** `series.title_romaji`, joined for the notification feed (never persisted on the row). */
  seriesTitle: string;
  season: number;
  episodes: number[];
  fromInfoHash: string | null;
  fromTitle: string;
  fromIndexer: string | null;
  toInfoHash: string | null;
  toTitle: string | null;
  toIndexer: string | null;
  /** `no_peers` | `idle` | `missing` | `no_candidate`. */
  reason: string;
  /** Probe facts for the swap (`verdict`, `peersConnected`, `ageSeconds`, `trackers`). */
  details: Record<string, unknown> | null;
  createdAt: string;
  /** Root of the chain the dropped row belonged to; `downloadId` when the row was pruned. */
  chainId: string;
}

export interface NewDownloadSwap {
  downloadId: string;
  nextDownloadId: string | null;
  seriesId: number;
  season: number;
  episodes: number[];
  fromInfoHash: string | null;
  fromTitle: string;
  fromIndexer: string | null;
  toInfoHash: string | null;
  toTitle: string | null;
  toIndexer: string | null;
  reason: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

/** One row's share of its chain's swaps, for `QueueItemDTO.swap` (T28.3). */
export interface QueueSwapSummary {
  /** Swaps whose dropped row belongs to this chain at or after this row's `swapIndex`. */
  count: number;
  /** Reason of the newest of those swaps. */
  reason: string;
  /** ISO-8601 instant of the newest of those swaps. */
  at: string;
}

export interface QueueHealthUpdate {
  verdict: string;
  checkedAt: string;
  details: Record<string, unknown>;
  strikes: number;
}

export interface QueueTransitionOptions {
  /** Hub event id that caused this transition, captured from `publishEvent`. */
  eventId?: number | null;
  lastError?: string | null;
  /** Increment `attempts` (retry path). */
  bumpAttempts?: boolean;
}
