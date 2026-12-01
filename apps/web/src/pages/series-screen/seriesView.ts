import type { ApiError } from '../../api/client';
import type { SeriesDetailDTO } from '../../api/types';

/**
 * What `/series/:id` can show before it has a series — the screen's four non-ready states, in the
 * order they win.
 *
 * The order is the rule (T7.3): an id that is not a positive integer is not a series at all; a
 * first read in flight is a skeleton and never a "not found"; a read that failed says so only while
 * there is nothing on screen — a reload that fails keeps the series the user is already reading;
 * and no series with no error is the one that went away. The page switches on this union, so the
 * four layouts are exhaustive instead of four independent guards.
 */
export type SeriesPageView =
  | { kind: 'invalid' }
  | { kind: 'loading' }
  | { kind: 'error'; error: ApiError }
  | { kind: 'missing' }
  | { kind: 'ready'; series: SeriesDetailDTO };

export type SeriesPageFallbackView = Exclude<SeriesPageView, { kind: 'ready' }>;

export const seriesPageView = (
  validId: boolean,
  loading: boolean,
  error: ApiError | null,
  series: SeriesDetailDTO | null,
): SeriesPageView => {
  if (!validId) return { kind: 'invalid' };
  if (loading && series === null && error === null) return { kind: 'loading' };
  if (error !== null && series === null) return { kind: 'error', error };
  if (series === null) return { kind: 'missing' };
  return { kind: 'ready', series };
};
