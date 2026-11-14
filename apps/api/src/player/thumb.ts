import type { AppConfig } from '../config/config.js';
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
): string | null => {
  const base = resolvePlayerBase(config.playerUrl, origin);
  if (base === '') return null;
  const query = new URLSearchParams();
  if (config.playerToken !== '') query.set('token', config.playerToken);
  query.set('t', String(seconds));
  return `${base}${path}?${query.toString()}`;
};

/** `/thumb/<hash>/<index>?…` for a torrent the player carries. */
export const torrentThumbUrl = (
  config: Pick<AppConfig, 'playerUrl' | 'playerToken'>,
  hash: string,
  fileIndex: number,
  seconds: number,
  origin?: string,
): string | null =>
  playerAssetUrl(
    config,
    `/thumb/${encodeURIComponent(hash)}/${Math.trunc(fileIndex)}`,
    seconds,
    origin,
  );

/** `/thumb/local/<ref>?…` for a file already in the library. */
export const localThumbUrl = (
  config: Pick<AppConfig, 'playerUrl' | 'playerToken'>,
  ref: string,
  seconds: number,
  origin?: string,
): string | null => playerAssetUrl(config, `/thumb/local/${ref}`, seconds, origin);

const VIDEO_EXTENSIONS = /\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts)$/i;

const basename = (path: string): string => path.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';

/**
 * Index of the video file inside a torrent — the `{index}` of every player route.
 *
 * The same rule the playback route uses: the file the row knows by name when it has one
 * (`episode_files.source_path`), else the largest video of the torrent. Here it is a preview rather
 * than a promise: an index the player cannot serve answers 404 and the screen falls back to its
 * neutral box, so no second "is this the right file" rule is invented.
 */
export const pickVideoIndex = (
  torrent: PlayerTorrent,
  torrentPath: string | null,
): number | null => {
  const videos = torrent.files.filter((file) => VIDEO_EXTENSIONS.test(file.name));
  if (videos.length === 0) return null;

  if (torrentPath !== null && torrentPath !== '') {
    const wanted = basename(torrentPath);
    const match = videos.find((file) => basename(file.name) === wanted);
    if (match !== undefined) return match.index;
  }

  return videos.reduce((best, file) => (file.length > best.length ? file : best)).index;
};
