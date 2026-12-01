import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import type { Episode, QueueItemWithContext } from '../db/types.js';
import { findEpisodeDownload } from './series.episodes.js';
import type { FileRemovedPayload, TorrentAction } from './series.events.js';

/**
 * Which torrent a removed file belonged to, and whether removing the file may drop that torrent
 * (T25.2, T25.3).
 *
 * Pure bookkeeping over rows the caller already read: no I/O, no clock, so the pack verdicts are
 * unit-tested directly.
 */

/** The torrent behind an episode's file; both fields are null when no queue row covers it. */
export interface EpisodeTorrent {
  /** Lower-case, as the executor matches it against `torrent-get`. */
  infoHash: string | null;
  /** The queue row's uuid, the `download_id` of every hub event about that torrent. */
  downloadId: string | null;
  /**
   * The episodes that queue row names in its own season — what the torrent is known to back. Empty
   * when no row covers the episode, which is also the case that has nothing to keep alive.
   */
  episodes: readonly number[];
}

/**
 * The torrent that produced an episode's file. Reads the already-loaded download list, so callers
 * resolve every file from a single `listBySeriesWithContext`. The queue row's own hash wins over
 * the release's (the release FK can be nulled), and the release is the fallback for rows imported
 * before the hash was copied onto the queue item.
 */
export const torrentForEpisode = (
  downloads: readonly QueueItemWithContext[],
  season: number,
  number: number,
): EpisodeTorrent => {
  const item = findEpisodeDownload(downloads, season, number)?.item;
  if (item === undefined) return { infoHash: null, downloadId: null, episodes: [] };
  const hash = item.infoHash ?? item.release?.infoHash ?? null;
  return {
    infoHash: hash === null ? null : normaliseInfoHash(hash),
    downloadId: item.id,
    episodes: item.episodes,
  };
};

/** True when the season still has a row of that number whose file sits in the library. */
export const stillHasFile = (
  episodes: readonly Episode[],
  season: number,
  number: number,
): boolean =>
  episodes.some((row) => row.season === season && row.number === number && row.file !== null);

/**
 * Whether the torrent behind one removed file still has work in the library (T25.3).
 *
 * A season pack backs several episodes at once, so the file that just left decides nothing by
 * itself: the torrent is `keep` while any *sibling* episode the same queue row names still has a
 * file, and `remove` only once none is left. Siblings are read from the roster the row itself
 * declared, never from "every episode of the season" — an episode grabbed in a separate torrent
 * must not keep an unrelated pack alive. With no covering row there is no roster to consult and
 * nothing the executor can act on, so the verdict is `remove`.
 */
export const packTorrentAction = (
  episodes: readonly Episode[],
  torrent: EpisodeTorrent,
  season: number,
  number: number,
): TorrentAction =>
  torrent.episodes.some((sibling) => sibling !== number && stillHasFile(episodes, season, sibling))
    ? 'keep'
    : 'remove';

/**
 * The `torrent_action` of every `file.removed` a series delete publishes (T25.3).
 *
 * The whole series is going away, so the grouping is only about the torrents: two files of the same
 * hash collapse into one client-side removal, and dropping the torrent after the first one would
 * make the second event re-remove something that is already gone. Every event of a hash is
 * therefore `keep` except the last, which is `remove`. A null hash is always `remove`: there is no
 * torrent to keep, and the executor skips it anyway.
 */
export const seriesRemovalActions = (
  payloads: readonly Pick<FileRemovedPayload, 'info_hash'>[],
): TorrentAction[] => {
  const pendingByHash = new Map<string, number>();
  for (const payload of payloads) {
    if (payload.info_hash === null) continue;
    pendingByHash.set(payload.info_hash, (pendingByHash.get(payload.info_hash) ?? 0) + 1);
  }

  return payloads.map((payload) => {
    if (payload.info_hash === null) return 'remove';
    const pending = pendingByHash.get(payload.info_hash) ?? 1;
    pendingByHash.set(payload.info_hash, pending - 1);
    return pending > 1 ? 'keep' : 'remove';
  });
};
