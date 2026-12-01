import { fromBooleanFlag } from '../codec.js';
import type { Episode, EpisodeFile, EpisodeFileMethod, EpisodeProgress } from '../types.js';
import { withDefault } from './row-values.js';

const FILE_METHODS = new Set<string | null>(['copy', 'hardlink', 'none']);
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
}

export interface EpisodeProgressRow {
  episode_id: number;
  position_seconds: number;
  duration_seconds: number;
  updated_at: string;
}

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
