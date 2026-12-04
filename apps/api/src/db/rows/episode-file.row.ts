import { nowIso } from '../codec.js';
import type { NewEpisodeFile } from '../types.js';
import { withDefault } from './row-values.js';

/**
 * The `episode_files` row both writes insert — one literal, so the scan and the importer can never
 * disagree about a column name or a default.
 *
 * `queue_item_id` is the row that imported the file (T65); null means "origin unknown", which is
 * what a library file the tracker never downloaded is. `imported_at` defaults to now, the moment
 * the api recorded the file (T36 uses it as "when the scan saw this path").
 */
export const episodeFileRow = (input: NewEpisodeFile) => ({
  episode_id: input.episodeId,
  path: input.path,
  source_path: input.sourcePath ?? null,
  method: input.method ?? null,
  queue_item_id: withDefault(input.queueItemId, null),
  size: input.size,
  quality: input.quality ?? null,
  release_group: input.releaseGroup ?? null,
  imported_at: input.importedAt ?? nowIso(),
});
