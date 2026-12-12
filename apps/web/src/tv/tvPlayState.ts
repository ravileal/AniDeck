import type { PlaybackDTO } from '../api/types';
import type { PlayerLabel } from './seriesNavigation';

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
  /**
   * The player bar's label, episode first (0.4.0): the bar paints `episode · series` as two spans,
   * so the route carries the pair and not the sentence the series screen used to assemble.
   */
  title: PlayerLabel;
  /** Where Esc/461 goes back to: the series screen. `null` only for a synthetic row. */
  seriesId: number | null;
  /** Episode whose progress the player reports; `null` when the row is not persisted. */
  episodeId: number | null;
  /**
   * The screen the viewer came from (run anime-tracker-ui-v6, defeito 10): `/tv` when the play was
   * born on the home, `/tv/series/:id` when it was born on the series page. Esc/461 lands here.
   */
  returnTo: TvPlayReturn;
}

/** The two origins a play can have, as the routes they land on. */
export type TvPlayReturn = '/tv' | `/tv/series/${number}`;

export interface TvPlayInput {
  playback: PlaybackDTO;
  /** The pair, or a sentence a caller already had (it becomes the series half). */
  title?: PlayerLabel | string | null;
  seriesId: number | null;
  episodeId: number | null;
  /** The origin of the play; omitted means "derive it from `seriesId`". */
  returnTo?: TvPlayReturn | null;
}

/**
 * The route's label, from whatever the caller has: the pair as is, or a sentence that becomes the
 * series half (`episode` empty, so the bar paints it as one line instead of inventing a split).
 *
 * An empty label falls back to the answer's own `title` — the release name the api sent — because a
 * bar with nothing on it is worse than one naming the file.
 */
function playerLabelOf(
  value: PlayerLabel | string | null | undefined,
  fallback: string,
): PlayerLabel {
  if (value !== null && typeof value === 'object') {
    const episode = typeof value.episode === 'string' ? value.episode.trim() : '';
    const series = typeof value.series === 'string' ? value.series.trim() : '';
    if (episode !== '' || series !== '') return { episode, series };
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text !== '') return { episode: '', series: text };
  return { episode: '', series: fallback };
}

/** Builds the route state of a press on a playable episode. */
export function tvPlayState(input: TvPlayInput): TvPlayState {
  return {
    playback: input.playback,
    title: playerLabelOf(input.title, input.playback.title),
    seriesId: finiteId(input.seriesId),
    episodeId: finiteId(input.episodeId),
    returnTo: readTvPlayReturn(input.returnTo, finiteId(input.seriesId)),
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
    title: playerLabelOf(raw.title, playback.title),
    seriesId: finiteId(raw.seriesId),
    episodeId: finiteId(raw.episodeId),
    returnTo: readTvPlayReturn(raw.returnTo, finiteId(raw.seriesId)),
  };
}

/** Where the player route lands when it closes: the series it came from, else the shelf. */
export function tvPlayReturnPath(seriesId: number | null): TvPlayReturn {
  return seriesId === null ? '/tv' : `/tv/series/${seriesId}`;
}

/**
 * The origin the route may return to (run anime-tracker-ui-v6, defeito 10), validated.
 *
 * A router state is user-editable, so the field is read as data: only the shelf and the series the
 * answer carried are destinations. Anything else — a foreign host, another series, a missing field
 * from a reload — falls back to the answer's own series, else the shelf.
 */
export function readTvPlayReturn(value: unknown, seriesId: number | null): TvPlayReturn {
  if (value === '/tv') return '/tv';
  if (typeof value === 'string') {
    const series = /^\/tv\/series\/(\d+)$/.exec(value);
    if (series !== null) {
      const id = finiteId(Number(series[1]));
      if (id !== null && (seriesId === null || id === seriesId)) return `/tv/series/${id}`;
    }
  }
  return tvPlayReturnPath(seriesId);
}

/** A positive integer id, or `null`: `Number(undefined)` must never become a route. */
const finiteId = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  if (!Number.isSafeInteger(value)) return null;
  return value;
};
