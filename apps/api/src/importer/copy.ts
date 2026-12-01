/**
 * Filesystem layer: place a plan's files into the library.
 *
 * Contract (docs/contracts.md §Import contract):
 * - copy through a `.part` sibling and `rename` it into place, so readers never see half a file;
 * - hardlink only when the caller says so (`hardlink`) or `auto` proves `st_dev` matches;
 * - verify size **and** sha256 on both sides before accepting a placement;
 * - an existing identical target is `skipped` (idempotent), a different one is a `conflict` and is
 *   never overwritten or deleted.
 *
 * The source file is read-only to this module: nothing here deletes or moves it.
 *
 * The shapes live in `copy.types.ts`, the filesystem primitives in `copy.fs.ts` and the per-file
 * placement in `copy.place.ts`; this module is the entry point the importer and the specs use.
 */

import type { ImportPlan } from './map.types.js';
import { placeOne } from './copy.place.js';
import type { ImportResult, PlaceOptions } from './copy.types.js';

export * from './copy.types.js';
export { sha256File } from './copy.fs.js';

/**
 * Place every planned episode. Per-file conflicts and skips are collected; an unexpected I/O error
 * (permissions, source vanished) throws so the queue layer can mark the import failed.
 */
export async function placeFile(
  plan: ImportPlan,
  options: PlaceOptions = { mode: 'auto' },
): Promise<ImportResult> {
  const result: ImportResult = {
    placed: [],
    skipped: [],
    conflicts: [],
    warnings: [...plan.warnings],
    totalBytes: 0,
  };

  for (const episode of plan.episodes) {
    await placeOne(episode, options.mode, result);
  }

  return result;
}
