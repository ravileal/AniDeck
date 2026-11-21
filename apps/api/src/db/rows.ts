import {
  fromBooleanFlag,
  parseNullableQueueState,
  parseNumberArray,
  parseObject,
  parseQueueState,
  parseStringArray,
  parseVerdict,
} from './codec.js';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { validateScoreProfile } from '@ravileal/anime-tracker-indexers';
import type {
  DownloadSwap,
  Episode,
  EpisodeFile,
  EpisodeProgress,
  ParsedReleaseData,
  QueueItem,
  QueueItemWithContext,
  QueueTransition,
  Release,
  ReleaseVerdict,
  Series,
} from './types.js';
import type { PrepareState } from './types.js';
import { isPrepareState } from './types.js';

/**
 * Row shapes are internal to the persistence layer: repositories translate them into domain types
 * at the boundary, so no caller ever sees a `snake_case` row (task T1.1 requirement).
 */

export interface SeriesRow {
  id: number;
  anilist_id: number;
  mal_id: number | null;
  title_romaji: string;
  title_english: string | null;
  title_native: string | null;
  synonyms: string;
  format: string;
  year: number | null;
  episodes_total: number | null;
  root_folder: string;
  monitored: number;
  auto_download: number;
  cover_image: string | null;
  /** AniList `bannerImage` (T37 F5); `NULL` for rows written before the column existed. */
  banner_image: string | null;
  /** JSON array of AniList genres; `'[]'` for rows written before the column existed. */
  genres: string;
  /** JSON array of studio names, main studio first; `'[]'` for older rows. */
  studios: string;
  /** AniList `averageScore` (0–100); `NULL` while AniList has no rating for the entry. */
  average_score: number | null;
  /** Normalised AniList synopsis (tags stripped, capped); `NULL` for rows written before the column. */
  description: string | null;
  /** Pt-BR synopsis (T41); `NULL` while no translation exists or the row predates the column. */
  description_pt: string | null;
  /** When the translation was produced; `NULL` exactly while `description_pt` is. */
  description_translated_at: string | null;
  season_index: number;
  score_profile: string | null;
  airing_status: string | null;
  next_episode_number: number | null;
  next_episode_at: string | null;
  created_at: string;
}

export interface EpisodeRow {
  id: number;
  series_id: number;
  season: number;
  number: number;
  title: string | null;
  air_date: string | null;
  monitored: number;
  has_file: number;
  /** The user's own "assistido" marker (T45); `0` for every row written before the column. */
  watched: number;
}

export interface EpisodeFileRow {
  id: number;
  episode_id: number;
  path: string;
  /** Null for rows imported before T25.3, and for files the api never saw as a torrent file. */
  source_path: string | null;
  /** `copy` / `hardlink` / `none`; null for rows written before the column existed (T36 scan). */
  method: string | null;
  size: number;
  quality: string | null;
  release_group: string | null;
  imported_at: string;
}

/** One row of `episode_progress` (T37 F5); `watched` is derived, never stored. */
export interface EpisodeProgressRow {
  episode_id: number;
  position_seconds: number;
  duration_seconds: number;
  updated_at: string;
}

export interface ReleaseRow {
  id: number;
  series_id: number;
  indexer: string;
  title: string;
  guid: string;
  info_hash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no seeder count (T23.1). */
  seeders: number | null;
  category: string | null;
  parsed: string;
  score: number;
  verdict: ReleaseVerdict;
  rejected_reason: string | null;
  reasons: string;
  published_at: string | null;
  fetched_at: string;
}

export interface QueueItemRow {
  id: string;
  series_id: number;
  release_id: number | null;
  season: number;
  episodes: string;
  magnet: string | null;
  torrent_url: string | null;
  info_hash: string | null;
  state: string;
  attempts: number;
  last_error: string | null;
  /** JSON array of episode numbers whose library file was deleted after this row imported (T25.1). */
  removed_episodes: string;
  /** Set when the torrent payload under the download dir was deleted from the queue (T25.1). */
  download_removed_at: string | null;
  /** Set when the user paused the torrent (T43); `NULL` means not paused. */
  paused_at: string | null;
  /** Player preparation leg (T71); `NULL` for a row no submission prepared. */
  prepare_state: string | null;
  /** Why that preparation failed (`player_unavailable`, …); `NULL` otherwise. */
  prepare_error: string | null;
  /** Root of the watchdog's swap chain (T28.3); `NULL` means this row is the root. */
  chain_id: string | null;
  swap_index: number;
  swap_reason: string | null;
  health_verdict: string | null;
  health_checked_at: string | null;
  /** JSON `TorrentHealth` snapshot of the last probe; `NULL` until a probe answers. */
  health_details: string | null;
  strikes: number;
  created_at: string;
  updated_at: string;
}

/** One row of `download_swaps` (T28.3). */
export interface DownloadSwapRow {
  id: string;
  download_id: string;
  next_download_id: string | null;
  series_id: number;
  season: number;
  episodes: string;
  from_info_hash: string | null;
  from_title: string;
  from_indexer: string | null;
  to_info_hash: string | null;
  to_title: string | null;
  to_indexer: string | null;
  reason: string;
  details: string | null;
  created_at: string;
  /** `COALESCE(queue_items.chain_id, queue_items.id)` from the join; `NULL` when the row is gone. */
  chain_id: string | null;
  series_title: string;
}

/**
 * `queue_items` joined with `series` and `releases` (T9.12). The release columns are aliased
 * because `releases.id` would collide with the queue row's own `id` and `series_id`.
 */
export interface QueueItemContextRow extends QueueItemRow {
  series_title: string;
  release_pk: number | null;
  release_series_id: number | null;
  release_indexer: string | null;
  release_title: string | null;
  release_guid: string | null;
  release_info_hash: string | null;
  release_size: number | null;
  release_seeders: number | null;
  release_category: string | null;
  release_parsed: string | null;
  release_score: number | null;
  release_verdict: string | null;
  release_rejected_reason: string | null;
  release_reasons: string | null;
  release_published_at: string | null;
  release_fetched_at: string | null;
}

export interface QueueTransitionRow {
  id: number;
  queue_item_id: string;
  from_state: string | null;
  to_state: string;
  event_id: number | null;
  at: string;
}

export const mapSeries = (row: SeriesRow): Series => ({
  id: row.id,
  anilistId: row.anilist_id,
  malId: row.mal_id,
  titleRomaji: row.title_romaji,
  titleEnglish: row.title_english,
  titleNative: row.title_native,
  synonyms: parseStringArray(row.synonyms),
  format: row.format,
  year: row.year,
  episodesTotal: row.episodes_total,
  rootFolder: row.root_folder,
  monitored: fromBooleanFlag(row.monitored),
  autoDownload: fromBooleanFlag(row.auto_download),
  coverImage: row.cover_image,
  bannerImage: row.banner_image ?? null,
  genres: parseStringArray(row.genres),
  studios: parseStringArray(row.studios),
  averageScore: row.average_score ?? null,
  description: row.description ?? null,
  descriptionPt: row.description_pt ?? null,
  descriptionTranslatedAt: row.description_translated_at ?? null,
  seasonIndex: row.season_index,
  scoreProfile: parseScoreProfile(row.score_profile),
  airingStatus: row.airing_status ?? null,
  nextEpisodeNumber: row.next_episode_number ?? null,
  nextEpisodeAt: row.next_episode_at ?? null,
  createdAt: row.created_at,
});

/**
 * A stored profile is only trusted after validation. Corrupt JSON or a profile written by an older
 * schema reads as `null` (the defaults still score); it never breaks a series read.
 */
const parseScoreProfile = (raw: unknown): SeriesScoreProfile | null => {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return validateScoreProfile(value);
  } catch {
    return null;
  }
};

export const mapEpisodeFile = (row: EpisodeFileRow): EpisodeFile => ({
  id: row.id,
  episodeId: row.episode_id,
  path: row.path,
  sourcePath: row.source_path ?? null,
  method:
    row.method === 'copy' || row.method === 'hardlink' || row.method === 'none' ? row.method : null,
  size: row.size,
  quality: row.quality,
  releaseGroup: row.release_group,
  importedAt: row.imported_at,
});

export const mapEpisode = (row: EpisodeRow, file: EpisodeFile | null): Episode => ({
  id: row.id,
  seriesId: row.series_id,
  season: row.season,
  number: row.number,
  title: row.title,
  airDate: row.air_date,
  monitored: fromBooleanFlag(row.monitored),
  hasFile: fromBooleanFlag(row.has_file),
  watched: fromBooleanFlag(row.watched),
  file,
});

export const mapEpisodeProgress = (row: EpisodeProgressRow): EpisodeProgress => ({
  episodeId: row.episode_id,
  positionSeconds: row.position_seconds,
  durationSeconds: row.duration_seconds,
  updatedAt: row.updated_at,
});

export const mapRelease = (row: ReleaseRow): Release => ({
  id: row.id,
  seriesId: row.series_id,
  indexer: row.indexer,
  title: row.title,
  guid: row.guid,
  infoHash: row.info_hash,
  size: row.size,
  seeders: row.seeders,
  category: row.category,
  parsed: parseObject(row.parsed) as ParsedReleaseData,
  score: row.score,
  verdict: parseVerdict(row.verdict),
  rejectedReason: row.rejected_reason,
  reasons: parseStringArray(row.reasons),
  publishedAt: row.published_at,
  fetchedAt: row.fetched_at,
});

export const mapQueueItem = (row: QueueItemRow): QueueItem => ({
  id: row.id,
  seriesId: row.series_id,
  releaseId: row.release_id,
  season: row.season,
  episodes: parseNumberArray(row.episodes),
  magnet: row.magnet,
  torrentUrl: row.torrent_url,
  infoHash: row.info_hash,
  state: parseQueueState(row.state),
  attempts: row.attempts,
  lastError: row.last_error,
  removedEpisodes: parseNumberArray(row.removed_episodes),
  downloadRemovedAt: row.download_removed_at,
  pausedAt: row.paused_at ?? null,
  prepareState: parsePrepareState(row.prepare_state),
  prepareError: row.prepare_error ?? null,
  chainId: row.chain_id ?? null,
  swapIndex: row.swap_index ?? 0,
  swapReason: row.swap_reason ?? null,
  healthVerdict: row.health_verdict ?? null,
  healthCheckedAt: row.health_checked_at ?? null,
  healthDetails: parseNullableObject(row.health_details),
  strikes: row.strikes ?? 0,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * `prepare_state` as a value (T71). An unknown string is a row written by a newer api: it is read as
 * "no preparation" instead of throwing, because a queue list must never fail over one column.
 */
const parsePrepareState = (raw: unknown): PrepareState | null => (isPrepareState(raw) ? raw : null);

/** A JSON object column, or `null` when the column is empty/malformed (never `{}` by accident). */
const parseNullableObject = (raw: unknown): Record<string, unknown> | null => {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

export const mapDownloadSwap = (row: DownloadSwapRow): DownloadSwap => ({
  id: row.id,
  downloadId: row.download_id,
  nextDownloadId: row.next_download_id,
  seriesId: row.series_id,
  seriesTitle: row.series_title,
  season: row.season,
  episodes: parseNumberArray(row.episodes),
  fromInfoHash: row.from_info_hash,
  fromTitle: row.from_title,
  fromIndexer: row.from_indexer,
  toInfoHash: row.to_info_hash,
  toTitle: row.to_title,
  toIndexer: row.to_indexer,
  reason: row.reason,
  details: parseNullableObject(row.details),
  createdAt: row.created_at,
  chainId: row.chain_id ?? row.download_id,
});

export const mapQueueItemWithContext = (row: QueueItemContextRow): QueueItemWithContext => ({
  ...mapQueueItem(row),
  seriesTitle: row.series_title,
  release:
    row.release_pk === null
      ? null
      : mapRelease({
          id: row.release_pk,
          series_id: row.release_series_id ?? row.series_id,
          indexer: row.release_indexer ?? '',
          title: row.release_title ?? '',
          guid: row.release_guid ?? '',
          info_hash: row.release_info_hash,
          size: row.release_size ?? 0,
          // Unknown stays unknown: the join never invents a live count (T23.1).
          seeders: row.release_seeders,
          category: row.release_category,
          parsed: row.release_parsed ?? '{}',
          score: row.release_score ?? 0,
          verdict: parseVerdict(row.release_verdict),
          rejected_reason: row.release_rejected_reason,
          reasons: row.release_reasons ?? '[]',
          published_at: row.release_published_at,
          fetched_at: row.release_fetched_at ?? '',
        }),
});

export const mapQueueTransition = (row: QueueTransitionRow): QueueTransition => ({
  from: parseNullableQueueState(row.from_state),
  to: parseQueueState(row.to_state),
  eventId: row.event_id,
  at: row.at,
});
