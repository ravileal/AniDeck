import type { AppConfig } from '../config/config.js';
import { distinctSeasonLabels, fileNamesEpisode } from '../scoring/scoring.preview.pack.js';
import { resolvePlayerBase } from './player-base.js';
import type { PlayerTorrent } from './player.port.js';

/**
 * Thumbnail URLs of the TV episode list (T37 F5, `/tmp/t37-f5-contract.md` §Miniaturas).
 *
 * The api never renders a frame: it only names the player resource the client should fetch, and the
 * player produces the JPEG from the file it already serves — locally for a library file
 * (`/thumb/local/<ref>`), from the torrent for a download in flight (`/thumb/<hash>/<index>`).
 *
 * The instant is the contract's: 10% of the duration when it is known (the progress row carries the
 * player's own duration), else 30 s. That is far enough in to skip title cards and intros, and it is
 * deterministic, so the same episode always shows the same frame.
 */

/** Where the frame sits when the duration is unknown. */
export const THUMB_FALLBACK_SECONDS = 30;

/** Fraction of the file the thumbnail is taken from (10%). */
export const THUMB_DURATION_FRACTION = 0.1;

/**
 * Seconds into the file the thumbnail is taken from: 10% of a known duration, else 30 s.
 *
 * A duration of `0`, a negative or a non-finite value is "unknown", never a seek to the start — a
 * frame at `t=0` is a black screen or a title card, which is why the fallback exists.
 */
export const thumbSeconds = (durationSeconds: number | null | undefined): number => {
  if (typeof durationSeconds !== 'number') return THUMB_FALLBACK_SECONDS;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return THUMB_FALLBACK_SECONDS;
  return Math.round(durationSeconds * THUMB_DURATION_FRACTION * 1000) / 1000;
};

/**
 * Absolute player URL of one thumbnail, token included when the player needs one.
 *
 * `path` is the player route (`/thumb/<hash>/<index>` or `/thumb/local/<ref>`); the base is
 * `PLAYER_URL` (`PLAYER_PUBLIC_URL` in the stack's `.env`) with its trailing slashes trimmed, and a
 * loopback base is rewritten to the host the client actually used — the same rule the playback URLs
 * follow, so a TV that opens the api by LAN address does not get `127.0.0.1` thumbnails.
 *
 * The token travels in the query string exactly like the HLS URLs the playback route hands the web,
 * so an `<img src>` needs no header and the credential stays out of the bundle.
 *
 * `null` when no public player base is configured: a path without an origin is not a URL, and
 * inventing `127.0.0.1` would point every remote TV at itself.
 */
export const playerAssetUrl = (
  config: Pick<AppConfig, 'playerUrl' | 'playerToken'>,
  path: string,
  seconds: number,
  origin?: string,
  version?: number | string | null,
): string | null => {
  const base = resolvePlayerBase(config.playerUrl, origin);
  if (base === '') return null;
  const query = new URLSearchParams();
  if (config.playerToken !== '') query.set('token', config.playerToken);
  query.set('t', String(seconds));
  // Spec 49: cache-bust. The player serves the JPEG with a long `Cache-Control`, so a reimported
  // episode (new `episode_files.id`) must name a new URL or the TV keeps the old frame.
  // Spec 52: the torrent source versions by the covering download's id instead (a string), so a
  // new download cycle naming the same hash also names a new URL — hence `string` joins `number`.
  if (version !== undefined && version !== null) query.set('v', String(version));
  return `${base}${path}?${query.toString()}`;
};

/** `/thumb/<hash>/<index>?…` for a torrent the player carries. */
export const torrentThumbUrl = (
  config: Pick<AppConfig, 'playerUrl' | 'playerToken'>,
  hash: string,
  fileIndex: number,
  seconds: number,
  origin?: string,
  version?: number | string | null,
): string | null =>
  playerAssetUrl(
    config,
    `/thumb/${encodeURIComponent(hash)}/${Math.trunc(fileIndex)}`,
    seconds,
    origin,
    version,
  );

/** `/thumb/local/<ref>?…` for a file already in the library. */
export const localThumbUrl = (
  config: Pick<AppConfig, 'playerUrl' | 'playerToken'>,
  ref: string,
  seconds: number,
  origin?: string,
  version?: number | null,
): string | null => playerAssetUrl(config, `/thumb/local/${ref}`, seconds, origin, version);

const VIDEO_EXTENSIONS = /\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts)$/i;

const basename = (path: string): string => path.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';

/** The episode a playback/thumb request is asking for, by number and season. */
export interface RequestedEpisode {
  episode: number;
  season: number;
}

/** Optional context inherited from the release that produced the torrent. */
export interface VideoIndexOptions {
  /**
   * True when the release is an explicitly unlabeled whole-series batch (`isUnlabeledBatch`).
   * The single-label guard is enforced from the real file list: only a list with at most one
   * distinct Sxx label is treated as season-agnostic.
   */
  readonly unlabeledBatch?: boolean;
}

/**
 * Index of the video file inside a torrent — the `{index}` of every player route.
 *
 * The file the row knows by name wins when it has one (`episode_files.source_path`). Without it,
 * an episode that was asked for is matched by the number its torrent file names (the canonical
 * `fileNamesEpisode` over the basename, so a pack folder cannot leak an episode into every file):
 * exactly one named file is that episode, and none — or several — refuses (`null`) instead of
 * guessing, which in a pack used to play the largest video. A one-video torrent needs no name:
 * that file is the only candidate. With no episode asked for at all, the historical largest-video
 * fallback stands (a queue row covering a whole pack names no single file).
 */
export const pickVideoIndex = (
  torrent: PlayerTorrent,
  torrentPath: string | null,
  requested?: RequestedEpisode | null,
  options?: VideoIndexOptions,
): number | null => {
  const videos = torrent.files.filter((file) => VIDEO_EXTENSIONS.test(file.name));
  if (videos.length === 0) return null;

  if (torrentPath !== null && torrentPath !== '') {
    const wanted = basename(torrentPath);
    const match = videos.find((file) => basename(file.name) === wanted);
    if (match !== undefined) return match.index;
  }

  const seasonAgnostic =
    options?.unlabeledBatch === true &&
    distinctSeasonLabels(videos.map((file) => basename(file.name))).length <= 1;

  if (requested !== undefined && requested !== null) {
    const named = videos.filter((file) =>
      fileNamesEpisode(basename(file.name), requested.episode, requested.season, {
        seasonAgnostic,
      }),
    );
    if (named.length === 1) return named[0]!.index;
    if (named.length > 1) return null;
    return videos.length === 1 ? videos[0]!.index : null;
  }

  return videos.reduce((best, file) => (file.length > best.length ? file : best)).index;
};
