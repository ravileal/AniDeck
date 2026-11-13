import { request } from './client';
import type { RequestOptions } from './client';
import type {
  PlaybackDTO,
  PlaybackKind,
  PlaybackSubtitleBadge,
  PlaybackSubtitleState,
} from './types';

/**
 * Playback data access and the player URL (task T36).
 *
 * The api decides *whether* the episode can be played and *which* subtitle it gets; this module
 * only turns that answer into the two things the screens need: an iframe `src` and a badge. The
 * player itself is `liveplay`, a separate origin (the stack's ingress), so nothing here is a media
 * request from the bundle — the iframe is the whole integration.
 */

/**
 * Path of the playback read. The two routes differ in the collection segment only (`episodes` is
 * plural, `queue` is not), which is why `kind` is a two-value union instead of a string.
 */
export function playbackPath(kind: PlaybackKind, id: number | string): string {
  const segment = encodeURIComponent(String(id));
  return kind === 'episode'
    ? `/api/v1/episodes/${segment}/playback`
    : `/api/v1/queue/${segment}/playback`;
}

/**
 * `GET /api/v1/episodes/:id/playback` / `GET /api/v1/queue/:id/playback`.
 *
 * A 503 `player_disabled` arrives as an `ApiError` (status 503, code `player_disabled`), which is
 * how the button tells "the player is off on this stack" from "the read failed".
 */
export const getPlayback = (
  kind: PlaybackKind,
  id: number | string,
  options: RequestOptions = {},
): Promise<PlaybackDTO> => request<PlaybackDTO>(playbackPath(kind, id), options);

/** The message the modal shows when the player is not configured on this stack (T36). */
export const PLAYER_DISABLED_MESSAGE = 'player não configurado neste stack';

/**
 * A build-time value from the bundle (`VITE_*`). Empty strings are absent: a `PLAYER_URL=` line in
 * an `.env` must read as "not configured", never as an empty origin.
 */
const envValue = (key: 'VITE_PLAYER_URL' | 'VITE_PLAYER_TOKEN'): string | null => {
  const value: unknown = import.meta.env[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};

/**
 * Public URL of the player. The answer wins over the build (`playerUrl` comes from the same api
 * that just answered `enabled:true`), and the bundle's `VITE_PLAYER_URL` is the fallback the spec
 * allows for a deployment that keeps the player URL only in its own env.
 */
export const playerBaseUrl = (playback: PlaybackDTO | null): string | null => {
  const fromApi = playback?.playerUrl ?? null;
  if (typeof fromApi === 'string' && fromApi.trim() !== '') return fromApi.trim();
  return envValue('VITE_PLAYER_URL');
};

/**
 * Token the player requires (`PLAYER_TOKEN` on its side). It is a build-time secret of the bundle,
 * not part of the `/playback` answer: the frozen contract carries no credential, and the modal only
 * ever hands it to the iframe's own origin.
 */
export const playerToken = (): string | null => envValue('VITE_PLAYER_TOKEN');

/** `base` split so the build appends params without re-encoding what the deploy already wrote. */
const splitUrl = (base: string): { path: string; params: URLSearchParams; fragment: string } => {
  const fragmentAt = base.indexOf('#');
  const fragment = fragmentAt === -1 ? '' : base.slice(fragmentAt);
  const withoutFragment = fragmentAt === -1 ? base : base.slice(0, fragmentAt);
  const queryAt = withoutFragment.indexOf('?');
  const path = queryAt === -1 ? withoutFragment : withoutFragment.slice(0, queryAt);
  const search = queryAt === -1 ? '' : withoutFragment.slice(queryAt + 1);
  return { path, params: new URLSearchParams(search), fragment };
};

/**
 * The iframe `src`: `?token=…&hash=…&index=…&autoplay=1` (T36).
 *
 * - The token comes from the deploy; a `token` already sitting in the base URL wins, because that
 *   one was written by whoever owns the ingress.
 * - `hash`/`index`/`autoplay` always come from the answer, so a stale base URL never plays the
 *   wrong file.
 * - `null` when there is nothing to open (no base URL, no hash or no file index): the modal then
 *   explains itself instead of painting a broken frame.
 */
export const playerSrc = (playback: PlaybackDTO | null): string | null => {
  if (playback === null) return null;
  const base = playerBaseUrl(playback);
  if (base === null) return null;
  // A library file (mode:"file", reason:"library_file") has no hash and no index: the api already
  // built the deep link as `?local=<ref>&autoplay=1`, so it is used verbatim instead of rebuilt.
  if (playback.hash === null || playback.hash === '') {
    return /[?&]local=[^&]+/.test(base) ? base : null;
  }
  if (playback.file_index === null) return null;

  const { path, params, fragment } = splitUrl(base);
  if (!params.has('token')) {
    const token = playerToken();
    if (token !== null) params.set('token', token);
  }
  params.set('hash', playback.hash);
  params.set('index', String(playback.file_index));
  params.set('autoplay', '1');

  const search = params.toString();
  return `${path}${search === '' ? '' : `?${search}`}${fragment}`;
};

/**
 * The subtitle badge: `PT-BR` (green) when the track is already Portuguese, `tradução ao vivo`
 * (amber) when the player will translate as it plays, `sem legenda` (grey) when there is none.
 * An unknown/absent answer reads as "no subtitle" — the modal never promises a track it did not
 * receive (T36).
 */
export const playbackSubtitleBadge = (playback: PlaybackDTO | null): PlaybackSubtitleBadge => {
  const state: PlaybackSubtitleState | null = playback?.subtitle?.state ?? null;
  switch (state) {
    case 'ptbr':
      return { label: 'PT-BR', tone: 'success' };
    case 'live':
      return { label: 'tradução ao vivo', tone: 'warning' };
    default:
      return { label: 'sem legenda', tone: 'neutral' };
  }
};

/**
 * One line under the badge: an episode still downloading is the whole point of the player, so the
 * modal says so instead of looking identical to a finished file.
 */
export const playbackModeLabel = (playback: PlaybackDTO | null): string | null => {
  switch (playback?.mode ?? null) {
    case 'live':
      return 'assistindo enquanto baixa';
    case 'file':
      return 'arquivo completo';
    default:
      return null;
  }
};

/**
 * What the modal says when the read failed. `player_disabled` is the api's own verdict and has its
 * own sentence; every other failure keeps the api's message, because a 502 from the player is a
 * different problem from a missing configuration.
 */
export const playbackErrorMessage = (error: {
  status?: number;
  code?: string;
  message?: string;
}): string => {
  if (error.code === 'player_disabled') return PLAYER_DISABLED_MESSAGE;
  const message = error.message ?? '';
  return message === '' ? 'Não foi possível abrir o player' : message;
};
