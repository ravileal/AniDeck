import { join } from 'node:path';
import type { Logger } from '@nestjs/common';
import type { AppConfig } from '../config/config.js';
import type { TransmissionPort } from '../queue/transmission.port.js';
import { describe } from './series.errors.js';
import {
  isInsideDownloads,
  isInsideLibrary,
  pruneEmptyDirectories,
} from './series.removal.paths.js';

/**
 * The download-client half of a series delete (T96).
 *
 * A deleted series leaves three facts behind for every file it downloaded: the library copy, the
 * torrent payload under `DOWNLOADS_PATH` and the torrent in the client. The first two are unlinked
 * by name; this module owns the third — and the directories the two leaves empty.
 */

/** What the delete needs to drop a torrent: the client, or `null` when none is configured. */
export interface TorrentClientPort {
  readonly transmission: TransmissionPort | null;
}

/** One torrent the delete could not drop, and why (`transmission_unavailable`, …). */
export interface TorrentRemovalFailure {
  readonly infoHash: string;
  readonly error: string;
}

/** The verdict of one batch: what the client confirmed and what it refused, per hash. */
export interface TorrentRemovalOutcome {
  readonly removed: string[];
  readonly failed: TorrentRemovalFailure[];
}

/**
 * Drops every torrent that fed a file the delete removed, once per hash.
 *
 * `deleteLocalData: false` on purpose: the library copy and the payload were already unlinked by
 * name, under a guard, and letting the client remove the payload *directory* would take a sibling
 * the api never inspected. A torrent the client no longer has is a success (`removeTorrent` treats
 * it as one).
 *
 * Never throws. A wedged or unconfigured client leaves the torrent in place, which the caller
 * reports per hash — the delete itself still completes, because the user's files are already gone.
 */
export const removeTorrents = async (
  deps: TorrentClientPort & { readonly logger: Pick<Logger, 'log' | 'warn'> },
  hashes: readonly string[],
): Promise<TorrentRemovalOutcome> => {
  const removed: string[] = [];
  const failed: TorrentRemovalFailure[] = [];
  for (const infoHash of new Set(hashes)) {
    if (deps.transmission === null) {
      deps.logger.warn(
        `series delete: no download client configured; torrent ${infoHash} was not removed`,
      );
      failed.push({ infoHash, error: 'transmission_not_configured' });
      continue;
    }
    try {
      await deps.transmission.removeTorrent(infoHash, false);
      deps.logger.log(`series delete: torrent ${infoHash} removed from the download client`);
      removed.push(infoHash);
    } catch (error) {
      deps.logger.warn(`series delete: could not remove torrent ${infoHash}: ${describe(error)}`);
      failed.push({ infoHash, error: describe(error) });
    }
  }
  return { removed, failed };
};

/**
 * Prunes the two trees a delete leaves empty: the library and the download payloads.
 *
 * Two calls because each root protects its own shared directory — the library root and
 * `downloads/anime` belong to the stack, not to the series that just went.
 */
export const pruneRemovedTrees = async (
  deps: { readonly logger: Pick<Logger, 'log'>; readonly config: AppConfig },
  directories: readonly string[],
): Promise<void> => {
  await pruneEmptyDirectories(
    deps.logger,
    { root: deps.config.libraryPath },
    directories.filter((dir) => isInsideLibrary(deps.config.libraryPath, dir)),
  );
  await pruneEmptyDirectories(
    deps.logger,
    {
      root: deps.config.downloadsPath,
      protected: [join(deps.config.downloadsPath, 'anime')],
    },
    directories.filter((dir) => isInsideDownloads(deps.config.downloadsPath, dir)),
  );
};
