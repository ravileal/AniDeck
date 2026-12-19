import { fromBooleanFlag } from '../codec.js';
import type {
  Episode,
  EpisodeFile,
  EpisodeFileMethod,
  EpisodeFilePlayback,
  EpisodeFilePlaybackState,
  EpisodePlaybackReason,
  EpisodeProgress,
} from '../types.js';
import { withDefault } from './row-values.js';

const FILE_METHODS = new Set<string | null>(['copy', 'hardlink', 'none']);
const PLAYBACK_STATES = new Set<string>(['unverified', 'player_unavailable', 'ready']);
const PLAYBACK_REASONS = new Set<string>(['player_unreachable', 'player_refused', 'file_missing']);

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
  /** The queue row whose import wrote this file (T65); null for rows of unknown origin. */
  queue_item_id: string | null;
  size: number;
  quality: string | null;
  release_group: string | null;
  imported_at: string;
  /** Persisted playback verdict state (spec 58); old rows default to `unverified`. */
  playback_state: string;
  /** Named reason when the probe failed; null otherwise. */
  playback_reason: string | null;
  /** Canonical file path the verdict was recorded against; null until a verdict exists. */
  playback_path: string | null;
  /** File size (bytes) the verdict was recorded against; null until a verdict exists. */
  playback_size: number | null;
  /** File `mtimeMs` the verdict was recorded against; null until a verdict exists. */
  playback_mtime: number | null;
}

export interface EpisodeProgressRow {
  episode_id: number;
  position_seconds: number;
  duration_seconds: number;
  updated_at: string;
}

const playbackStateOf = (raw: unknown): EpisodeFilePlaybackState =>
  typeof raw === 'string' && PLAYBACK_STATES.has(raw)
    ? (raw as EpisodeFilePlaybackState)
    : 'unverified';

const playbackReasonOf = (raw: unknown): EpisodePlaybackReason | null =>
  typeof raw === 'string' && PLAYBACK_REASONS.has(raw) ? (raw as EpisodePlaybackReason) : null;

const mapEpisodeFilePlayback = (row: EpisodeFileRow): EpisodeFilePlayback => ({
  state: playbackStateOf(row.playback_state),
  reason: playbackReasonOf(row.playback_reason),
  path: withDefault(row.playback_path, null),
  size: typeof row.playback_size === 'number' ? row.playback_size : null,
  mtimeMs: typeof row.playback_mtime === 'number' ? row.playback_mtime : null,
});

export const mapEpisodeFile = (row: EpisodeFileRow): EpisodeFile => ({
  id: row.id,
  episodeId: row.episode_id,
  path: row.path,
  sourcePath: withDefault(row.source_path, null),
  method: FILE_METHODS.has(row.method) ? (row.method as EpisodeFileMethod) : null,
  queueItemId: withDefault(row.queue_item_id, null),
  size: row.size,
  quality: row.quality,
  releaseGroup: row.release_group,
  importedAt: row.imported_at,
  playback: mapEpisodeFilePlayback(row),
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
