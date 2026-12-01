import type { Episode, QueueItem, QueueItemWithContext, QueueState } from '../db/types.js';
import type { PlaybackDto } from './dto/playback.dto.js';

/**
 * The playback target and the pure predicates both routes decide with.
 *
 * A *target* is the queue row a playback belongs to plus the episode behind the request (or `null`
 * on the queue route, where a row may cover a pack). Everything here is data-in/data-out: no port,
 * no config, no I/O — which is what makes these rules unit-testable on their own.
 */

/** Everything the decision needs about the row being played. */
export interface PlaybackTarget {
  row: QueueItem;
  /** The episode behind the request, or `null` for the queue route (a row may cover a pack). */
  episode: Episode | null;
  /** Newest `queue_item_translations` delivery of the row, or `null`. */
  translation: { status: string } | null;
  /** Library file to ask the translator for, or `null` while the episode is still downloading. */
  libraryPath: string | null;
  /** The torrent's own name for that file (`episode_files.source_path`), the index hint. */
  torrentPath: string | null;
  /**
   * T47: the library file of this episode was deleted after the torrent imported it, so the
   * player's completed copy must not be served as "the file".
   */
  fileRemoved: boolean;
}

/**
 * What `POST …/watch` hands the player (T37 F6 S3).
 *
 * `hash`/`magnet` are the torrent itself, `episodeId`/`queueItemId` the identity whose playback
 * is answered (the same pair `PlaybackTarget` already knows how to resolve), `title` the name an
 * answer has to carry while no torrent names the file yet.
 */
export interface PreparePlaybackInput {
  /** Lower-case infohash of the torrent the episode needs, or `null` when the release has none. */
  hash: string | null;
  /** Magnet to hand the player when it does not carry the torrent yet; `null` when unbuildable. */
  magnet: string | null;
  /** Persisted episode id, or `null` for a synthetic row (then the queue route answers). */
  episodeId: string | null;
  /** Queue row the episode belongs to (`null` only for a library file, which never gets here). */
  queueItemId: string | null;
  title: string;
  /** The request's `Host`, for the loopback rewrite of the player URLs. */
  origin?: string;
}

/**
 * `present` — the player already had the torrent (nothing written anywhere);
 * `added` — this call handed it over; `unavailable`/`magnet_unavailable` — the playback is a
 * `mode:"none"` answer carrying the reason.
 */
export type PreparedPlaybackStatus = 'present' | 'added' | 'unavailable' | 'magnet_unavailable';

export interface PreparedPlayback {
  playback: PlaybackDto;
  status: PreparedPlaybackStatus;
}

export const normalizeHash = (infoHash: string | null): string | null => {
  const hash = (infoHash ?? '').trim().toLowerCase();
  return hash === '' ? null : hash;
};

/** A finished torrent is the only one that plays as a file; `downloading` is live by definition. */
export const isLive = (row: QueueItem, torrent: { percentDone: number }): boolean =>
  row.state === 'downloading' || torrent.percentDone < 1;

/**
 * States that legitimately have no library file yet (T45): the download is still on its way, so
 * `assistir enquanto baixa` may play it. Anything else — `imported` above all — with no file is a
 * file that was deleted, and no cached torrent identity may bring it back.
 */
const DOWNLOAD_IN_FLIGHT_STATES: readonly QueueState[] = [
  'queued',
  'published',
  'downloading',
  'importing',
];

export const isDownloadInFlight = (state: QueueState): boolean =>
  DOWNLOAD_IN_FLIGHT_STATES.includes(state);

/**
 * Paths an episode records for its library file, in the order they are tried (T73).
 *
 * `path` is where the importer put the file, `source_path` the name the torrent gave it — an
 * in-place download writes the same absolute path in both, a scan may fill only one. Empty strings
 * are dropped here so the loop that stats them has nothing to special-case.
 */
export const libraryCandidates = (episode: Episode): string[] =>
  [episode.file?.path, episode.file?.sourcePath].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.trim() !== '',
  );

/**
 * Whether the library file of this episode was deleted after its torrent imported it (T47).
 *
 * The removal is written by `DELETE …/episodes/:s/:n/file` on the queue rows that imported the
 * episode, so it is the one signal that says "the file the player still carries is not ours any
 * more". An episode of a pack that was never imported carries no such mark and keeps playing from
 * the player's torrent.
 */
export const deletedFromLibrary = (row: QueueItem, episodeNumber: number): boolean =>
  (row.removedEpisodes ?? []).includes(episodeNumber);

/**
 * Everything the decision needs about one episode of a queue row: the paths `episode_files` records
 * are tried in `libraryCandidates` order, and a missing file row is two `null`s, never `undefined`.
 */
export const playbackTargetOf = (
  row: QueueItem,
  episode: Episode,
  translation: { status: string } | null,
  fileRemoved: boolean,
): PlaybackTarget => {
  const file = episode.file;
  if (file === undefined || file === null) {
    return { row, episode, translation, libraryPath: null, torrentPath: null, fileRemoved };
  }
  return {
    row,
    episode,
    translation,
    libraryPath: file.path,
    torrentPath: file.sourcePath ?? null,
    fileRemoved,
  };
};

/**
 * The queue row that produced an episode: the newest row covering `(series, season, episode)`, with
 * an `imported` row winning over a later re-grab because it is the one whose file is on disk.
 *
 * T71 narrows that: the imported row only wins while the episode still has a file. Once the file is
 * deleted and the episode is downloaded again, that settled row is history — it can only answer
 * `no_file` — while the row the submission just grabbed is the one the player is preparing.
 */
export const pickProducingRow = (
  rows: readonly QueueItemWithContext[],
  episode: Episode,
): QueueItemWithContext | null => {
  const covering = rows.filter(
    (row) => row.season === episode.season && row.episodes.includes(episode.number),
  );
  if (covering.length === 0) return null;

  const preferred = episode.hasFile ? covering : covering.filter((row) => row.state !== 'imported');
  const candidates = preferred.length > 0 ? preferred : covering;

  return (
    [...candidates].sort((left, right) => {
      const rank = Number(right.state === 'imported') - Number(left.state === 'imported');
      if (rank !== 0) return rank;
      return right.createdAt.localeCompare(left.createdAt);
    })[0] ?? null
  );
};
