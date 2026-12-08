import type { PlayerTarget } from '@ravileal/liveplay-player';
import { normaliseInfoHashOrNull } from '../../../../packages/domain/src/hash.js';
import { isPlayableAnswer } from '../../../../packages/domain/src/playback-rules.js';
import { playerBaseUrl as legacyPlayerUrl, playerToken as bundleToken } from '../api/playback';
import type { PlaybackDTO } from '../api/types';

/**
 * What the player UI library opens, derived from the api's `/playback` answer (T38). Pure on
 * purpose: both screens mount the same library from the same answer, so they cannot disagree.
 *
 * The api hands `playerBaseUrl` (public origin, no `?token=`) and `playerToken` apart; the library
 * appends the token itself. `playerUrl` stays for legacy iframe/deep-link consumers.
 *
 * The verdict and hash rules come from the pure domain source: the web bundle has no alias for the
 * domain root, so these two modules are bundled straight from `packages/domain/src`.
 */

/** Public origin of the player, without any query string, or `null` when nothing is configured. */
export function playerBase(playback: PlaybackDTO | null): string | null {
  if (playback === null) return null;
  const fromApi = (playback.playerBaseUrl ?? '').trim();
  if (fromApi !== '') return absoluteBase(stripQuery(fromApi));
  // Older api (no `playerBaseUrl`): the base is `playerUrl` minus its query — that one carries the
  // token the library must not receive twice — and, last, the bundle's `VITE_PLAYER_URL`, which is
  // the fallback the T36 spec already allowed for a deploy that keeps the origin only in its env.
  const legacy = legacyPlayerUrl(playback) ?? '';
  return legacy.trim() === '' ? null : absoluteBase(stripQuery(legacy.trim()));
}

/**
 * A root-relative base (`/player`, the same-origin proxy of `player.proxy.ts`) becomes absolute.
 *
 * The library concatenates `baseUrl` with a path and also passes the *already joined* playlist URL
 * through `api.url()` in its HLS `xhrSetup`; with a relative base that second pass prefixes it
 * again and the manifest is requested at `/player/player/hls/...` (measured on the live library).
 * With an absolute base the join recognises the URL and returns it untouched.
 */
function absoluteBase(base: string): string {
  if (!base.startsWith('/')) return base;
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return origin === '' ? base : `${origin}${base}`;
}

/** The player's session token; `''` when the answer carries none (the player has none). */
export function playerCredential(playback: PlaybackDTO | null): string {
  const token = (playback?.playerToken ?? '').trim();
  if (token !== '') return token;
  // The legacy deep link carries the token in its query: taking it from there keeps an older api
  // working instead of mounting a player that will answer 401 to everything. The bundle's
  // `VITE_PLAYER_TOKEN` is the last resort the T36 spec allowed.
  const fromDeepLink = tokenFromQuery(playback?.playerUrl ?? '');
  return fromDeepLink === '' ? (bundleToken() ?? '') : fromDeepLink;
}

/**
 * `{kind:'torrent',hash,index}` for a torrent, `{kind:'local',ref}` for a library file, `null` when
 * the answer names nothing playable.
 *
 * A library file is the answer with no hash but a `/hls/local/<ref>/…` URL (or a `?local=<ref>`
 * deep link) — the ref is the absolute path in base64url, the same value the player decodes. The
 * torrent branch needs both halves, because index `0` on the wrong file plays the wrong thing.
 */
export function playbackTarget(playback: PlaybackDTO | null): PlayerTarget | null {
  if (!isPlayableAnswer(playback)) return null;

  const hash = normaliseInfoHashOrNull(playback.hash);
  if (hash !== null && playback.file_index !== null) {
    return { kind: 'torrent', hash, index: playback.file_index };
  }

  const ref = localRef(playback);
  return ref === null ? null : { kind: 'local', ref };
}

/** The base64url library ref of a local answer, from the deep link first and the HLS URL second. */
export function localRef(playback: PlaybackDTO | null): string | null {
  if (playback === null) return null;

  const fromDeepLink = paramOf(playback.playerUrl ?? '', 'local');
  if (fromDeepLink !== null) return fromDeepLink;

  const match = /\/hls\/local\/([^/?#]+)\//.exec(playback.hls_url ?? '');
  return match?.[1] ?? null;
}

/** Drop the query and the fragment of an absolute URL; anything unparsable is returned as is. */
function stripQuery(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return url.replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
}

/** Query parameter of a URL, or `null` when it is absent, empty or the URL cannot be parsed. */
function paramOf(url: string, name: string): string | null {
  const queryAt = url.indexOf('?');
  if (queryAt === -1) return null;
  const value = new URLSearchParams(url.slice(queryAt + 1).split('#')[0] ?? '').get(name);
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/** `token` of a legacy `playerUrl`, or `''`. */
const tokenFromQuery = (url: string): string => paramOf(url, 'token') ?? '';
