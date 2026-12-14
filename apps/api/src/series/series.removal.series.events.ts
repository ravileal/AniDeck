import type { Series } from '../db/types.js';
import type { FileRemovedPayload, SeriesRemovedPayload } from './series.events.js';
import { fileRemovedKey, seriesRemovedKey } from './series.events.js';
import { publishBestEffort } from './series.publish.js';
import type { RemovalDeps } from './series.removal.deps.js';
import type { UnlinkedFile } from './series.removal.unlink.js';
import { seriesRemovalActions } from './series.torrent.js';

/**
 * The batch of events a series delete owes the hub (T25.3, T96).
 *
 * One `file.removed` per unlinked file, each with its batch-scoped `torrent_action` (a torrent that
 * backs two of the files is only removed on the last of them), then `series.removed`. Best effort
 * through `publishBestEffort`: the delete already happened, and the hub retries what it receives —
 * an outage costs a delivery, not the user's action.
 */
export const publishSeriesRemovals = async (
  deps: RemovalDeps,
  series: Series,
  unlinked: readonly UnlinkedFile[],
  deleteFiles: boolean,
): Promise<void> => {
  const actions = seriesRemovalActions(unlinked.map((entry) => entry.payload));
  for (const [index, entry] of unlinked.entries()) {
    const action = actions[index] ?? 'remove';
    await publishBestEffort<FileRemovedPayload>(deps.publisher, deps.logger, {
      topic: 'file.removed',
      payload: {
        ...entry.payload,
        torrent_action: action,
        // Spec 50: the series delete is the one flow that may delete torrent data, and only on
        // the last `remove` of a hash — earlier keeps (and a null hash, which has no torrent to
        // clean) publish `false`.
        torrent_delete_data: action === 'remove' && entry.payload.info_hash !== null,
      },
      idempotencyKey: fileRemovedKey(entry.fileId),
    });
  }
  await publishBestEffort<SeriesRemovedPayload>(deps.publisher, deps.logger, {
    topic: 'series.removed',
    payload: {
      event: 'SeriesDelete',
      title: series.titleRomaji,
      series_id: series.id,
      path: series.rootFolder,
      deleted_files: deleteFiles,
    },
    idempotencyKey: seriesRemovedKey(series.id),
  });
};
