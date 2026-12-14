import { LIVE_DOWNLOAD_STATES, normaliseInfoHash } from '@ravileal/anideck-domain';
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

/**
 * One episode named by some queue row sharing a torrent's infohash (spec 50).
 *
 * `active` is true when a live row (`queued|published|downloading|importing`, a paused row
 * included — the marker never changes the state) names it: such an episode keeps the torrent
 * even before it has a library file.
 */
export interface EpisodeTorrentRosterEntry {
  season: number;
  episode: number;
  active: boolean;
}

/** The torrent behind an episode's file; both fields are null when no queue row covers it. */
export interface EpisodeTorrent {
  /** Lower-case, as the executor matches it against `torrent-get`. */
  infoHash: string | null;
  /** The queue row's uuid, the `download_id` of every hub event about that torrent. */
  downloadId: string | null;
  /**
   * The episodes named, in the covered episode's own season, by **every** queue row sharing this
   * infohash — not only the covering row: a pack grabbed in two rows backs both rosters from one
   * torrent. Empty when no row covers the episode, which is also the case that has nothing to
   * keep alive.
   */
  episodes: readonly number[];
  /**
   * The same cross-row union with seasons and live flags, for episodes outside the covered
   * season. Optional because some callers build this object by hand from one row (the queue
   * cancel's own removal passes the cancelled row); `packTorrentAction` then falls back to
   * `episodes` alone, exactly as it did before the cross-row verdict existed.
   */
  roster?: readonly EpisodeTorrentRosterEntry[];
}

const isLiveRow = (state: QueueItemWithContext['state']): boolean =>
  (LIVE_DOWNLOAD_STATES as readonly string[]).includes(state);

/** A row's hash: its own first, the release's as the fallback, normalised; null when neither. */
const hashOfRow = (row: QueueItemWithContext): string | null => {
  const hash = row.infoHash ?? row.release?.infoHash ?? null;
  return hash === null ? null : normaliseInfoHash(hash);
};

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
  const hash = hashOfRow(item);
  // Every row the same torrent backs, not only the covering one (spec 50): two grabs of one
  // pack live on two rows, and a verdict that reads only the covering row's roster cannot see
  // the sibling file the other row imported. With no hash there is no torrent to share, so the
  // roster is just the covering row's own episodes.
  const sameHash = hash === null ? [item] : downloads.filter((row) => hashOfRow(row) === hash);
  const byPair = new Map<string, EpisodeTorrentRosterEntry>();
  for (const row of sameHash) {
    for (const episode of row.episodes) {
      const key = `${row.season}:${episode}`;
      const known = byPair.get(key);
      byPair.set(key, {
        season: row.season,
        episode,
        active: (known?.active ?? false) || isLiveRow(row.state),
      });
    }
  }
  const roster = [...byPair.values()];
  return {
    infoHash: hash,
    downloadId: item.id,
    episodes: [...new Set(roster.filter((entry) => entry.season === season).map((e) => e.episode))],
    roster,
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
 * Whether the torrent behind one removed file still has work in the library (T25.3, spec 50).
 *
 * A season pack backs several episodes at once, so the file that just left decides nothing by
 * itself: the torrent is `keep` while any *sibling* episode still has a file in the library, or
 * is named by a live row of the same hash — and `remove` only once neither holds. Siblings are
 * read from the rosters rows of this hash declared, never from "every episode of the season" —
 * an episode grabbed in a separate torrent must not keep an unrelated pack alive. Torrent
 * objects built by hand carry no roster; their `episodes` keep deciding on their own. With no
 * covering row there is no roster to consult and nothing the executor can act on, so the verdict
 * is `remove`.
 */
export const packTorrentAction = (
  episodes: readonly Episode[],
  torrent: EpisodeTorrent,
  season: number,
  number: number,
): TorrentAction => {
  const hasSiblingFile = torrent.episodes.some(
    (sibling) => sibling !== number && stillHasFile(episodes, season, sibling),
  );
  const rosterKeeps =
    torrent.roster?.some(
      (entry) =>
        !(entry.season === season && entry.episode === number) &&
        (entry.active || stillHasFile(episodes, entry.season, entry.episode)),
    ) ?? false;
  return hasSiblingFile || rosterKeeps ? 'keep' : 'remove';
};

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
