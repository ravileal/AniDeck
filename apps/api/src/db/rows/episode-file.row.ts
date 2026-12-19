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
 *
 * Spec 58 adds the persisted playback verdict: inserting without a verdict stores `unverified`
 * (never `ready`), and replacing a row without one resets the old verdict/identity so a stale
 * `ready` cannot survive a replaced file.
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
  playback_state: input.playback?.state ?? 'unverified',
  playback_reason: input.playback?.reason ?? null,
  playback_path: input.playback?.path ?? null,
  playback_size: input.playback?.size ?? null,
  playback_mtime: input.playback?.mtimeMs ?? null,
});
