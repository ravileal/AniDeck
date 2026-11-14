import type { PlaybackDTO } from '../api/types';

/**
 * What `/tv/play` receives from the series screen through the router (T38).
 *
 * The player used to be a whole-page navigation to *another origin*, so the only thing that could
 * travel was a URL, and coming back was `history.back()` against a fresh document. Mounted inside
 * the app the route stays in the same document, so the series screen hands the answer it already
 * has to the route as `state` — the playback the api just decided for *this* press (mode, hash,
 * index, subtitle verdict) plus the two identities the return trip needs.
 *
 * Everything is validated by `readTvPlayState`: a router state is user-editable (a reload, a
 * bookmark, a devtools poke), and the player route must refuse a shape it cannot mount instead of
 * throwing inside an effect.
 */
export interface TvPlayState {
  /** The api's answer for the episode the viewer pressed OK on. */
  playback: PlaybackDTO;
  /** Title shown by the player's own bar (the release name, else the episode title). */
  title: string;
  /** Where Esc/461 goes back to: the series screen. `null` only for a synthetic row. */
  seriesId: number | null;
  /** Episode whose progress the player reports; `null` when the row is not persisted. */
  episodeId: number | null;
  /** The automatic PT-BR subtitle, as the chip was when the viewer pressed OK. */
  translate: boolean;
}

export interface TvPlayInput {
  playback: PlaybackDTO;
  title?: string | null;
  seriesId: number | null;
  episodeId: number | null;
  translate: boolean;
}

/** Builds the route state of a press on a playable episode. */
export function tvPlayState(input: TvPlayInput): TvPlayState {
  return {
    playback: input.playback,
    title: (input.title ?? '').trim() === '' ? input.playback.title : (input.title ?? '').trim(),
    seriesId: finiteId(input.seriesId),
    episodeId: finiteId(input.episodeId),
    translate: input.translate === true,
  };
}

/** The route state, or `null` when `state` is not something this route can mount. */
export function readTvPlayState(state: unknown): TvPlayState | null {
  if (typeof state !== 'object' || state === null) return null;
  const raw = state as Partial<TvPlayState>;
  const playback = raw.playback;
  if (typeof playback !== 'object' || playback === null) return null;
  if (typeof playback.enabled !== 'boolean' || typeof playback.mode !== 'string') return null;

  return {
    playback,
    title: typeof raw.title === 'string' ? raw.title : playback.title,
    seriesId: finiteId(raw.seriesId),
    episodeId: finiteId(raw.episodeId),
    translate: raw.translate === true,
  };
}

/** Where the player route lands when it closes: the series it came from, else the shelf. */
export function tvPlayReturnPath(seriesId: number | null): string {
  return seriesId === null ? '/tv' : `/tv/series/${seriesId}`;
}

/** A positive integer id, or `null`: `Number(undefined)` must never become a route. */
const finiteId = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  if (!Number.isSafeInteger(value)) return null;
  return value;
};
