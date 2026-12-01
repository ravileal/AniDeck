/**
 * Web-side mirrors of the frozen API contracts (docs/contracts.md).
 *
 * These types are intentionally duplicated instead of imported from `apps/api`: the web bundle
 * must never pull Nest packages (or Node-only code) into the browser. When the contract changes,
 * this file changes in the same commit — the api is the source of truth, this is its consumer view.
 *
 * Timestamps stay `string` (ISO-8601 UTC with milliseconds) on purpose: the UI formats them at the
 * edge and never needs a `Date` in state.
 */

/** `IMPORT_MODE` (contracts §Runtime configuration). */
export type ImportMode = 'copy' | 'hardlink' | 'auto';

/**
 * Queue state machine states (contracts §DTOs, `QueueItemDTO.state`). `swapped` is terminal for
 * one torrent: the tracker dropped it and moved the chain to the next candidate (T28.4).
 */
export type QueueState =
  | 'queued'
  | 'published'
  | 'downloading'
  | 'importing'
  | 'imported'
  | 'failed'
  | 'cancelled'
  | 'swapped';

/**
 * What a row is doing, as the screens read it (T71): the pipeline state with the player's
 * preparation leg folded in — `queued → preparing → downloading → importing → imported`, plus
 * `failed` (with a reason), `cancelled` and `swapped`. The api derives it; the web never does.
 */
export type QueuePhase =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'importing'
  | 'imported'
  | 'failed'
  | 'cancelled'
  | 'swapped';

/** Why the tracker dropped a torrent and asked for the next candidate (T28.4, wire vocabulary). */
export type QueueSwapReason = 'no_peers' | 'idle' | 'missing' | 'no_candidate' | 'manual';

/** Scorer verdict: `unsure` is surfaced to the user, never auto-grabbed. */
export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/** Subtitle signal produced by the release-title parser. */
export type SubtitleVerdict = 'ptbr' | 'multi' | 'eng' | 'raw' | 'unknown';

/** `GET /health` — always 200; dependencies are reported instead of thrown. */
export interface HealthDTO {
  status: 'ok';
  db: 'ok' | 'down';
  hub: 'ok' | 'down';
  version: string;
}

/** `GET /config` — the non-secret subset the shell renders. */
export interface ConfigDTO {
  libraryPath: string;
  downloadsPath: string;
  hubUrl: string;
  importMode: ImportMode;
  version: string;
  indexers: string[];
}

/** `GET /api/v1/metadata/search?q=&limit=` — AniList passthrough, cached server-side. */
export interface AnimeMetadataDTO {
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: string[];
  format: string | null;
  year: number | null;
  episodesTotal: number | null;
  status: string | null;
  coverImage: string | null;
  /** Normalised AniList synopsis (already plain text); `null` when AniList has none. */
  description?: string | null;
  /**
   * T42 ranking number on search answers: `tier + titleScore` (3.x exact title, 2.x prefix,
   * 1.x every query token, 0.x some tokens). Absent on every other metadata read.
   */
  matchScore?: number;
  /**
   * T48: AniList's airing schedule by episode number (`episode → ISO-8601 UTC`), as the metadata
   * routes already answer it. The season tab reads it to tell a show that airs **today** from the
   * rest of the cour; optional because an api deployed before the field leaves it absent.
   */
  airDates?: Record<number, string>;
}

/** AniList's calendar seasons (T42), in calendar order. */
export type MediaSeason = 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL';

/** `GET /api/v1/metadata/season?season=&year=&limit=` query (T42). */
export interface SeasonalAnimeQuery {
  season?: MediaSeason;
  year?: number;
  limit?: number;
  /** 1-based AniList page of the cour (T63); omitted means page 1. */
  page?: number;
  /** `refresh=1` (T63): read past the api's per-window cache. */
  refresh?: boolean;
}

/** One `Media.relations` edge of the preview endpoint (api `AnimeRelation`, task T9.16). */
export interface AnimeRelationDTO {
  relationType: string;
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  format: string | null;
  year: number | null;
  status: string | null;
  coverImage: string | null;
}

/**
 * `GET /api/v1/metadata/anilist/:id` — the metadata of one entry plus its relation edges and the
 * local series id, `null` while the entry is not tracked (task T9.16).
 */
export interface AnimePreviewDTO extends AnimeMetadataDTO {
  relations: AnimeRelationDTO[];
  trackedSeriesId: number | null;
}

/** `SeriesDTO`. */
export interface SeriesDTO {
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
  /** The one season this tracked item is (T9.15). Films still carry `1`. */
  season: number;
  rootFolder: string;
  monitored: boolean;
  /** Queue the best release of every missing episode when the series is added (T9.18). */
  autoDownload: boolean;
  /**
   * AniList `status` verbatim: `RELEASING`, `FINISHED`, `NOT_YET_RELEASED`, `CANCELLED`,
   * `HIATUS`; `null` for a row stored before the column existed. The library uses it to stop
   * offering "follow future episodes" on a finished show.
   */
  airingStatus: string | null;
  /**
   * The first episode AniList reports as not yet aired — on a `NOT_YET_RELEASED` series, the
   * premiere; `null` when none is known.
   */
  nextEpisodeNumber: number | null;
  /**
   * That episode's ISO-8601 UTC airing time — the countdown's only source; `null` with the number.
   * A releasing series counts to its next episode, an announced one to this instant as its premiere.
   */
  nextEpisodeAt: string | null;
  coverImage: string | null;
  /**
   * The AniList synopsis in its original language (plain text), or `null` when AniList has none
   * (T41). Kept as the fallback: the screens print `descriptionPt` when it exists and this one
   * otherwise, so a translator outage never blanks the synopsis.
   */
  description?: string | null;
  /** The same synopsis in pt-BR; `null`/absent until the refresh translated it. */
  descriptionPt?: string | null;
  createdAt: string;
}

/** `EpisodeFileDTO`. */
export interface EpisodeFileDTO {
  id: number;
  episodeId: number;
  path: string;
  size: number;
  quality: string | null;
  releaseGroup: string | null;
  importedAt: string;
}

/** `EpisodeDTO.status` — what the tracker has done with the episode (tasks T9.17, T20.1). */
export type EpisodeStatus =
  'imported' | 'downloading' | 'failed' | 'ready' | 'upcoming' | 'untracked';

/**
 * T47 — "sem arquivo" · "arquivo no lugar, player não respondeu" · "pronto".
 *
 * The api derives it per row from the file in the library and the last player verdict of that file;
 * only `ready` means the player proved it can open it.
 */
export type EpisodePlayerState = 'no_file' | 'player_unavailable' | 'ready';

/** Why the player could not open the file (`EpisodeDTO.playback.reason`). */
export type EpisodePlayerProbeReason = 'player_unreachable' | 'player_refused' | 'file_missing';

/** `EpisodeDTO.playback` (T47). */
export interface EpisodePlayerDTO {
  state: EpisodePlayerState;
  reason: EpisodePlayerProbeReason | null;
}

/** The queue row covering an episode, as the row offers an action for it (task T20.1). */
export interface EpisodeDownloadRefDTO {
  queueItemId: string;
  state: QueueState;
  /** The row's phase (T71); absent from an api deployed before the field, never `undefined` after. */
  phase?: QueuePhase;
  /** Why the player's preparation failed (`player_unavailable`, …), when the phase is `failed`. */
  prepareError?: string | null;
}

/**
 * Where playback stopped for one episode (T37 F5), as the api derives it per read.
 *
 * `watched` is the api's verdict at `WATCHED_REMAINING_RATIO`; the web never recomputes it, or the
 * two would disagree the day the ratio changes. Reached the card through T49's "Continuar
 * assistindo" list, which reads the server's own progress instead of `localStorage`.
 */
export interface EpisodeProgressDTO {
  positionSeconds: number;
  durationSeconds: number;
  watched: boolean;
}

/** Where the episode sits inside the pack its covering download names (task T9.17). */
export interface EpisodePackDTO {
  /** 1-based position inside `episodes`, ascending. */
  position: number;
  total: number;
}

/** `EpisodeDTO`; `file` is `null`/absent until the importer places it. */
export interface EpisodeDTO {
  /** Persisted row id, or `null` for a synthetic row derived from releases (task T9.10). */
  id: number | null;
  seriesId: number;
  season: number;
  number: number;
  title: string | null;
  /** Persisted date, else AniList's schedule, else the release date behind the download. */
  airDate: string | null;
  monitored: boolean;
  hasFile: boolean;
  /**
   * `true` when the episode's air date is known and has passed (api `isAired`). Independent of
   * `monitored`: an unmonitored series must still tell a released episode from a future one.
   */
  aired: boolean;
  file?: EpisodeFileDTO | null;
  status: EpisodeStatus;
  /**
   * The user's own "assistido" marker (T45), answered by the api together with the player's
   * watched verdict. Independent of `hasFile`: an episode with no file can be watched.
   */
  watched?: boolean;
  /** Where playback stopped; `null` when nobody played it or the row has no file (T37 F5). */
  progress?: EpisodeProgressDTO | null;
  /** Absolute frame URL the TV list paints; the series table does not use it (T37 F5). */
  thumbUrl?: string | null;
  /** The queue row covering this episode (active, or the newest in any state); `null` when none. */
  download?: EpisodeDownloadRefDTO | null;
  /** Non-null only when the covering download is a pack. */
  pack: EpisodePackDTO | null;
  /** `true` when the api derived this row from releases; such a row has no id and is read-only. */
  synthetic: boolean;
  /**
   * T47: file × player. `player_unavailable` means the bytes are in the library but the player
   * could not open them — a preparation failure, never "pronto". Optional so a row stored by an
   * older api (or a fixture) still type-checks; the api always sends it.
   */
  playback?: EpisodePlayerDTO;
}

/** One AniList relation edge as the detail screen consumes it (api `SeriesRelationDto`). */
export interface SeriesRelationDTO {
  relationType: string;
  anilistId: number;
  titleRomaji: string;
  titleEnglish: string | null;
  format: string | null;
  year: number | null;
  coverImage: string | null;
  /** Local series id when the related AniList entry is also tracked; `null` otherwise. */
  trackedSeriesId: number | null;
}

/** `GET /api/v1/series/:id` — the series plus its episodes and AniList relations. */
export interface SeriesDetailDTO extends SeriesDTO {
  episodes: EpisodeDTO[];
  relations: SeriesRelationDTO[];
}

/** `ReleaseDTO.parsed` (T3.3 parser fields). */
export interface ParsedReleaseDTO {
  resolution: '480p' | '720p' | '1080p' | '2160p' | null;
  source: 'BD' | 'WEB' | 'TV' | 'DVD' | null;
  codec: 'h264' | 'h265' | 'av1' | null;
  audio: ('jpn' | 'eng' | 'ptbr' | 'multi')[];
  group: string | null;
  season: number | null;
  episodes: number[];
  isSeasonPack: boolean;
  isBatch: boolean;
  version: number;
  subs: SubtitleVerdict;
  confidence: number;
}

/** `ReleaseDTO`. */
export interface ReleaseDTO {
  id: number;
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no seeder count (T23.1); `0` means dead. */
  seeders: number | null;
  category: string | null;
  parsed: ParsedReleaseDTO;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
  /**
   * The file this release fetches for the requested episode (task T20.1): named only for a
   * multi-episode row whose page names exactly one file; `null` everywhere else.
   */
  file?: string | null;
  /** Size in bytes of `file` (T22.2); `null` unless the row names a file with a known size. */
  fileSize?: number | null;
  /** The feed's release date (ISO-8601 UTC), or `null` when the indexer sent none. */
  publishedAt: string | null;
  fetchedAt: string;
}

/** One row of `QueueItemDTO.transitions`. */
export interface QueueTransitionDTO {
  from: string | null;
  to: string;
  eventId: number | null;
  at: string;
}

/** `QueueItemDTO.series` — the FK guarantees the row exists (T9.12). */
export interface QueueSeriesDTO {
  id: number;
  title: string;
}

/** `QueueItemDTO.source` — provenance of the release the download came from. */
export interface QueueSourceDTO {
  indexer: string;
  title: string;
  /** `releases.guid` when absolute http(s); `null` for relative or `urn:` guids. */
  pageUrl: string | null;
  infoHash: string | null;
  size: number;
  category: string | null;
}

/** One `QueueItemDTO.timeline` entry: the first transition into that state. */
export interface QueueTimelineEntryDTO {
  state: QueueState;
  at: string;
}

/**
 * One torrent of the hub's live `download.progress` sample, as `GET /api/v1/queue/stream`
 * relays it (task T24.1). The api translates the hub's snake_case wire payload and lowercases
 * `infoHash`, which is the key the row joins on against `QueueSourceDTO.infoHash`.
 */
export interface TorrentProgressDTO {
  /** Lowercase, same casing as `QueueSourceDTO.infoHash`; the join key. */
  infoHash: string;
  name: string;
  /** Transmission's percent done, `0`–`100`. */
  percent: number;
  rateDownload: number;
  rateUpload: number;
  /** `null` means "no estimate", which is different from "zero seconds left". */
  etaSeconds: number | null;
  /** Transmission status code: `4` downloading, `5`/`6` seeding (used by `progressLabel`). */
  status: number;
  leftBytes: number;
  totalBytes: number;
  downloadedBytes: number;
  downloadDir: string;
  error: number;
  errorString: string;
}

/** Payload of one `download.progress` sample (`snapshot` and `progress` frames). */
export interface DownloadProgressDTO {
  source: string;
  /** When the hub sampled Transmission; the only truth for freshness (T24.1). */
  sampledAt: string;
  count: number;
  torrents: TorrentProgressDTO[];
}

/**
 * `event: queue` body (T29.1): the queue screen's only source of rows.
 *
 * `revision` grows by one per build on the api, so a client that receives a frame from an older
 * read (it can happen around a connect) keeps the newer one instead of painting backwards.
 */
export interface QueueSnapshotDTO {
  revision: number;
  generatedAt: string;
  count: number;
  items: QueueItemDTO[];
}

/** `event: snapshot|progress` body: the api's envelope around one hub sample. */
export interface ProgressEnvelopeDTO {
  topic: string;
  seq: number;
  receivedAt: string;
  payload: DownloadProgressDTO;
}

/** One file of a torrent pack (`GET /api/v1/queue/:id/files`, task T9.20). */
export interface TorrentFileDTO {
  index: number;
  name: string;
  size: number;
  bytesCompleted: number;
  wanted: boolean;
}

/** Answer of `POST /api/v1/queue/:id/files` — the selection that was published. */
export interface QueueFilesResultDTO {
  downloadId: string;
  files: number[];
}

/**
 * One library file the importer placed for a queue item (task T26.2). `size` is that single file,
 * not the torrent: a 12-episode pack placed as 12 files arrives as 12 entries.
 */
export interface QueueFileInfoDTO {
  episode: number;
  /** `basename(path)` of the library file. */
  name: string;
  /** Bytes of that one file. */
  size: number;
  path: string;
}

/** How the subtitle pass ended for one download (task T26.2); `translating` is the pass in flight. */
export type QueueTranslationStatus = 'translating' | 'ok' | 'skipped' | 'failure';

/**
 * What the subtitle pipeline did with the downloaded file. `null` until it has run, or when the
 * api does not track it — the row then says nothing instead of guessing.
 */
export interface QueueTranslationDTO {
  status: QueueTranslationStatus;
  /** ISO-8601 UTC of the delivery. */
  at: string;
  reason: string | null;
  /** Share of the subtitle cues already translated, 0–100 (T27); `null` when the pass did not say. */
  progress: number | null;
}

/**
 * The last swap that touched a queue row (T28.4). `swap` is `null` for a row that never swapped;
 * the row keeps the chain's current torrent, this only carries the reason the previous one was
 * dropped.
 */
export interface QueueSwapDTO {
  /** How many torrents the chain dropped before the current one; `> 0` enables the history. */
  count: number;
  reason: QueueSwapReason;
  /** ISO-8601 UTC of the last swap. */
  at: string;
}

/** `QueueItemDTO`; `id` doubles as `download_id` in hub events. */
export interface QueueItemDTO {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state: QueueState;
  /** T71: the derived phase (`queued`/`preparing`/`downloading`/…); absent only on an older api. */
  phase?: QueuePhase;
  /** Why the player's preparation failed, when the phase is `failed`. */
  prepareError?: string | null;
  attempts: number;
  lastError: string | null;
  /** When the payload of this row was deleted from the download client (T43); absent = never. */
  downloadRemovedAt?: string | null;
  /**
   * When the user paused this download (T43); absent/`null` when it is not paused. Optional so an
   * api deployed before the field leaves the row quiet instead of throwing.
   */
  pausedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  series: QueueSeriesDTO;
  source: QueueSourceDTO | null;
  timeline: QueueTimelineEntryDTO[];
  /** Library files the importer placed; `[]` until it placed one. */
  files: QueueFileInfoDTO[];
  translation: QueueTranslationDTO | null;
  transitions?: QueueTransitionDTO[];
  /**
   * Identity of the swap chain (T28.4). Optional so an api deployed before the field leaves the
   * row quiet instead of throwing; the same defensive reading `files` gets.
   */
  chainId?: string | null;
  /** Last swap of this row's chain; `null`/absent when it never swapped. */
  swap?: QueueSwapDTO | null;
}

/** Probe facts the api recorded when it judged one torrent (T28.4). */
export interface QueueHistoryHealthDTO {
  verdict: QueueSwapReason;
  /** ISO-8601 UTC of the probe. */
  checkedAt: string;
  /** Connected peers at the probe; `null` when the client did not report it. */
  peersConnected: number | null;
  /** The probe's own explanation — it carries tracker seeds when the tracker announced them. */
  reason: string | null;
}

/** One torrent the chain consulted (`GET /api/v1/queue/:id/history`, T28.4). */
export interface QueueHistoryTorrentDTO {
  id: string;
  state: QueueState;
  infoHash: string | null;
  title: string;
  indexer: string;
  season: number;
  episodes: number[];
  /** 0-based position in the chain, so the modal can order it the way it happened. */
  swapIndex: number;
  /** Why this torrent was dropped; `null` while it is the chain's current one. */
  swapReason: string | null;
  createdAt: string;
  updatedAt: string;
  health: QueueHistoryHealthDTO | null;
}

/** One side of a swap: the torrent that was dropped or the one that replaced it. */
export interface QueueSwapSideDTO {
  downloadId: string | null;
  infoHash: string | null;
  title: string;
  indexer: string;
}

/** The probe result behind one swap decision. */
export interface QueueSwapDetailsDTO {
  verdict: QueueSwapReason;
  peersConnected: number | null;
  /** How long the dropped torrent had been idle, in seconds. */
  ageSeconds: number | null;
}

/** One swap of the chain, oldest first as the api returns it. */
export interface QueueHistorySwapDTO {
  id: string;
  at: string;
  reason: string;
  from: QueueSwapSideDTO;
  /** `null` when no candidate was left to swap into (the chain ended). */
  to: QueueSwapSideDTO | null;
  details: QueueSwapDetailsDTO | null;
}

/** `GET /api/v1/queue/:id/history` (T28.4). `chainId` is internal and never rendered. */
export interface QueueHistoryDTO {
  chainId: string | null;
  items: QueueHistoryTorrentDTO[];
  swaps: QueueHistorySwapDTO[];
}

/** One row of `GET /api/v1/queue/swaps` — a swap with enough context to open its chain. */
export interface QueueSwapEntryDTO {
  id: string;
  at: string;
  reason: string;
  seriesId: number;
  seriesTitle: string;
  season: number;
  episodes: number[];
  chainId: string;
  downloadId: string;
  from: { infoHash: string | null; title: string; indexer: string };
  /** `null` when the chain ended for lack of a candidate. */
  to: { infoHash: string | null; title: string; indexer: string } | null;
}

/** `GET /api/v1/queue/swaps?sinceHours=&limit=` (T28.4). */
export interface QueueSwapReportDTO {
  sinceHours: number;
  count: number;
  swaps: QueueSwapEntryDTO[];
}

/** `POST /api/v1/series` body. */
export interface AddSeriesInput {
  anilistId: number;
  monitored?: boolean;
  /** Defaults to `true` on the api: adding the series also queues its missing episodes. */
  autoDownload?: boolean;
  /** What to download when the series is added; wins over the two flags above (T20.2). */
  mode?: 'all' | 'future' | 'none';
  rootFolder?: string;
}

/** `PATCH /api/v1/series/:id` body. */
export interface UpdateSeriesInput {
  monitored?: boolean;
  autoDownload?: boolean;
  titleRomaji?: string;
}

/** `POST /api/v1/queue` body; idempotent per `releaseId` while active. */
export interface CreateQueueItemInput {
  releaseId: number;
  season?: number;
  episodes?: number[];
}

/** `GET /api/v1/series?monitored=` query. */
export interface ListSeriesQuery {
  monitored?: boolean;
}

/** `GET /api/v1/series/:id/episodes?season=` query. */
export interface ListEpisodesQuery {
  season?: number;
}

/** `GET /api/v1/series/:id/releases?season=&episode=&refresh=` query. */
export interface ListReleasesQuery {
  season?: number;
  episode?: number;
  refresh?: boolean;
}

/** Release provenance of the download detail route (task T9.17). */
export interface EpisodeDownloadTorrentDTO {
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no seeder count (T23.1). */
  seeders: number | null;
  category: string | null;
  publishedAt: string | null;
  score: number;
  verdict: ReleaseVerdict;
}

/** One transition of the covering queue row (task T9.17). */
export interface EpisodeDownloadTransitionDTO {
  from: QueueState | null;
  to: QueueState;
  at: string;
}

/** `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17). */
export interface EpisodeDownloadDTO {
  queueItemId: string;
  state: QueueState;
  /** The row's phase (T71): `preparing` while the player accepts the torrent. */
  phase?: QueuePhase;
  /** Why the preparation failed, or `null`. */
  prepareError?: string | null;
  createdAt: string;
  updatedAt: string;
  pack: boolean;
  season: number;
  episodes: number[];
  torrent: EpisodeDownloadTorrentDTO | null;
  transitions: EpisodeDownloadTransitionDTO[];
  file: EpisodeFileDTO | null;
}

/** `DELETE /api/v1/series/:id?deleteFiles=` query. */
export interface DeleteSeriesQuery {
  deleteFiles?: boolean;
}
/**
 * Answer of `POST /api/v1/series/:id/download-all` (T9.18). A report, not a resource: `queued` is
 * what this call added to the queue, `skipped` what already had a file / was in flight / was
 * unmonitored, and `failed` names every episode that could not be queued.
 */
export interface DownloadAllResultDTO {
  seriesId: number;
  queued: number;
  skipped: number;
  episodes: number[];
  failed: { episode: number; reason: string }[];
}

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` (T37 F5, reached from the library card
 * by T49).
 *
 * `playback` is the `GET /api/v1/episodes/:id/playback` body, field for field: the caller hands it
 * straight to the player, whether the call queued a download (202) or found the episode already
 * playable (200). `queueItemId` is the row the episode belongs to — the one just created, the one
 * already in flight, or the imported row behind the library file — and `null` only when a library
 * file no queue row produced plays.
 */
export interface WatchEpisodeDTO {
  queueItemId: string | null;
  /**
   * T71: the phase at answer time. `preparing` is a success, not a wait the screen has to time out:
   * the submission answered before the player did, on purpose.
   */
  state?: QueuePhase;
  /** `null` whenever the route did not wait for the player — the normal `preparing` answer. */
  playback: PlaybackDTO | null;
}

/**
 * Answer of `DELETE /api/v1/series/:id` (T49): how many library files the removal actually
 * unlinked. Always `0` when `deleteFiles=false` — the default leaves every file on disk.
 */
export interface RemoveSeriesResultDTO {
  deletedFiles: number;
}

/** `GET /api/v1/queue?state=` query. */
export interface ListQueueQuery {
  state?: QueueState;
}

/**
 * How the live player serves this file (T36): `live` is an episode still downloading in the
 * client, `file` an imported file, `none` when there is nothing to stream.
 */
export type PlaybackMode = 'live' | 'file' | 'none';

/** Which route answers the read: one episode by its row id, or one queue item by its uuid. */
export type PlaybackKind = 'episode' | 'queue';

/** What subtitle the player will show, decided by the api at play time (T36). */
export type PlaybackSubtitleState = 'ptbr' | 'live' | 'none';

/** Where that subtitle comes from: a PT-BR track in the container, a translation, or nothing. */
export type PlaybackSubtitleSource = 'embedded' | 'translated' | 'none';

/**
 * The track the player must start on (T41). `ordinal` is the position inside the file's own track
 * list (what the bundle selects), `index` the absolute stream index (`null` for a stored
 * translation). A track tagged `und` and titled "Português" is still a PT-BR track.
 */
export interface PlaybackSubtitleTrackDTO {
  ordinal: number;
  index: number | null;
  lang: string;
  title: string;
  source: PlaybackSubtitleSource;
}

/** The subtitle half of the playback answer — the modal's badge reads only `state`. */
export interface PlaybackSubtitleDTO {
  state: PlaybackSubtitleState;
  source: PlaybackSubtitleSource;
  /**
   * `false` exactly when the file's own PT-BR track is served and nothing is translated (T41).
   * Absent means the api predates the field.
   */
  translated?: boolean;
  /** The chosen PT-BR track; absent when the api predates the field or nothing is served. */
  track?: PlaybackSubtitleTrackDTO | null;
}

/** The three labels the badge can wear, in the kit's tone vocabulary (T36). */
export interface PlaybackSubtitleBadge {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
}

/**
 * `GET /api/v1/episodes/:id/playback` and `GET /api/v1/queue/:id/playback` (T36).
 *
 * `enabled:false` is the feature flag: the player is not configured on the stack, so the screens
 * draw no button at all. `503 {error:"player_disabled"}` carries the same verdict as an HTTP error
 * for the routes that cannot answer a body.
 *
 * `hash` + `file_index` are what the iframe needs (the player identifies the torrent itself);
 * `hls_url` is optional and only informational for now.
 */
export interface PlaybackDTO {
  enabled: boolean;
  mode: PlaybackMode;
  hash: string | null;
  /** 0-based index of the episode's file inside the torrent (Transmission's numbering). */
  file_index: number | null;
  title: string;
  hls_url: string | null;
  subtitle: PlaybackSubtitleDTO;
  /** Why there is nothing to play; rendered verbatim by the modal when present. */
  reason?: string;
  /**
   * Public player URL, when the api carries it with the answer (the contract allows it here or in
   * `GET /config`). Absent means the bundle's `VITE_PLAYER_URL` is the only source (T36).
   */
  playerUrl?: string | null;
  /**
   * Public player origin **without** the credential — the `baseUrl` the player UI library mounts
   * with (T38). Empty/absent when nothing is configured or the api predates the field.
   */
  playerBaseUrl?: string;
  /**
   * The player's session token (`PLAYER_TOKEN`), verbatim; **empty** when the player runs without
   * one. The library's `token`, and the `X-Player-Token` of a progress report (T38).
   */
  playerToken?: string;
}

// The playback client lives beside the DTO it mirrors (task T36) and is deliberately NOT re-exported
// from this module: a type module that also re-exports a value module which imports the HTTP client
// closes a cycle (`types -> playback -> client -> types`). Consumers import it from `./playback`.

/** Verbatim hub payload accepted by `POST /api/v1/events/download.completed` (snake_case). */
export interface DownloadCompletedPayload {
  event: 'torrent-done';
  hash: string;
  name: string;
  dir: string;
  download_id: string;
}

/** Response of `POST /api/v1/events/download.completed`. */
export interface DownloadCompletedResultDTO {
  ok: true;
  imported: boolean;
}
