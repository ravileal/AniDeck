import type { ImportedFileEpisode } from '../../types.js';

/**
 * The queue module's own vocabulary: table names, the joined column list and the three row shapes
 * that only these queries read. Kept apart from `db/rows` because nothing outside the queue stores
 * needs them.
 */

export const ITEMS = 'queue_items';
export const TRANSITIONS = 'queue_item_transitions';
export const SERIES = 'series';
export const RELEASES = 'releases';
export const EPISODES = 'episodes';
export const FILES = 'episode_files';
export const TRANSLATIONS = 'queue_item_translations';
export const SWAPS = 'download_swaps';
export const BLOCKLIST = 'blocklist';
export const OUTBOX = 'queue_outbox';

/** One row of the files join below: the library file plus the episode it belongs to (T26.1). */
export interface ImportedFileRow {
  series_id: number;
  season: number;
  number: number;
  path: string;
  size: number;
}

/** One row of `queue_item_translations`, read newest first (T26.1). */
export interface TranslationRow {
  download_id: string;
  status: string;
  reason: string | null;
  file: string;
  translated_at: string;
}

/** One swap joined with the dropped row's chain position (T28.3). */
export interface ChainSwapRow {
  download_id: string;
  chain_id: string | null;
  swap_index: number;
  reason: string;
  created_at: string;
}

export const toImportedFileEpisode = (
  row: Pick<ImportedFileRow, 'series_id' | 'season' | 'number'>,
): ImportedFileEpisode => ({
  seriesId: row.series_id,
  season: row.season,
  number: row.number,
});

/**
 * Column list of `listWithContext`. `queue_items.*` keeps the row mapping identical to `list`;
 * every release column is aliased so `releases.id`/`series_id` do not collide with the queue row's.
 */
export const QUEUE_CONTEXT_COLUMNS = [
  `${ITEMS}.*`,
  `${SERIES}.title_romaji as series_title`,
  `${RELEASES}.id as release_pk`,
  `${RELEASES}.series_id as release_series_id`,
  `${RELEASES}.indexer as release_indexer`,
  `${RELEASES}.title as release_title`,
  `${RELEASES}.guid as release_guid`,
  `${RELEASES}.info_hash as release_info_hash`,
  `${RELEASES}.size as release_size`,
  `${RELEASES}.seeders as release_seeders`,
  `${RELEASES}.category as release_category`,
  `${RELEASES}.parsed as release_parsed`,
  `${RELEASES}.score as release_score`,
  `${RELEASES}.verdict as release_verdict`,
  `${RELEASES}.rejected_reason as release_rejected_reason`,
  `${RELEASES}.reasons as release_reasons`,
  `${RELEASES}.published_at as release_published_at`,
  `${RELEASES}.fetched_at as release_fetched_at`,
];
