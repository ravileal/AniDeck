import type { AnimeMetadataDTO } from '../../api/types';

/**
 * Everything one cour remembers while the viewer is elsewhere on the screen (T63 §2).
 *
 * Pages, end-of-list, error and whether a request is in flight all live in this shape, keyed by
 * `season:year` in the screen's window map, so coming back to a cour costs no request and the wall
 * paints the pages that already arrived.
 */
export interface SeasonWindowState {
  entries: readonly AnimeMetadataDTO[];
  /** Last page that arrived; `0` until the first answer. */
  page: number;
  /** Whether the route said the cour continues (`x-season-has-next`). */
  hasNext: boolean;
  loading: boolean;
  error: string | null;
}

/** A cour nobody has opened yet: no pages, no end-of-list, nothing in flight. */
export const emptyWindow = (): SeasonWindowState => ({
  entries: [],
  page: 0,
  hasNext: false,
  loading: false,
  error: null,
});

/** Appends a page, dropping entries the cour already showed (AniList can shift between pages). */
export function mergeEntries(
  current: readonly AnimeMetadataDTO[],
  page: readonly AnimeMetadataDTO[],
): AnimeMetadataDTO[] {
  const seen = new Set(current.map((anime) => anime.anilistId));
  return [...current, ...page.filter((anime) => !seen.has(anime.anilistId))];
}
