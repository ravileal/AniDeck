import type { AnimeMetadataDTO } from '../api/types';

/**
 * What a **preview opened from a search result** owes the shelf when the viewer comes back (T66 §2).
 *
 * The search lives in the shell, so leaving `/tv` for `/tv/anilist/:id` unmounts it: the query, the
 * answers and the ring's stop are gone by the time the viewer presses Voltar, and the shelf used to
 * open on its default card with an empty field — the result they had just chosen lost. The route
 * state is the one thing that survives a route change without putting the query in the address bar
 * (where it would also change what `rail:library` promises), so the preview carries it and gives it
 * back.
 *
 * `searchReturnOf` decides what travels (only a search result owes anything); `tvSearchTermOf` reads
 * it on the other side, and answers `''` for every other history entry — a series card, a deep
 * link, a reload of `/tv`.
 */

/**
 * The last answers this document read, per term.
 *
 * A preview unmounts the search with the shelf, so the answers are gone when the viewer comes back
 * — and a query that has to wait 250 ms for its debounce paints an empty wall in the meantime, with
 * no card for the ring to stand on. The cache is the same in-document memory as `tvFocusMemory`
 * (not storage: a reload starts clean), and it is only a *seed*: the query still re-reads AniList
 * and replaces these answers as soon as the new ones arrive.
 */
let cached: { term: string; results: readonly AnimeMetadataDTO[] } | null = null;

/** The answers a restored query paints before it re-reads, or none for a term it never saw. */
export function cachedAnswers(term: string): AnimeMetadataDTO[] {
  if (term === '' || cached?.term !== term) return [];
  return [...cached.results];
}

/** Records the answers of `term`, and hands them back so the caller sets one value. */
export function rememberAnswers(term: string, results: AnimeMetadataDTO[]): AnimeMetadataDTO[] {
  cached = { term, results };
  return results;
}

/** The history state of a preview opened from the rail's search. */
export interface TvSearchReturn {
  readonly tvSearchTerm: string;
}

/** The state a preview must carry back, or `null` when the viewer came from anywhere else. */
export function searchReturnOf(kind: 'series' | 'result', term: string): TvSearchReturn | null {
  return kind === 'result' && term.trim() !== '' ? { tvSearchTerm: term } : null;
}

/** The state `/tv` is navigated with on the way back: the one the preview came with, when it is one. */
export function returnStateOf(state: unknown): TvSearchReturn | null {
  const term = tvSearchTermOf(state);
  return term === '' ? null : { tvSearchTerm: term };
}

/** The term the shelf restores from that state; `''` for anything that is not one. */
export function tvSearchTermOf(state: unknown): string {
  if (state === null || typeof state !== 'object') return '';
  const term = (state as { tvSearchTerm?: unknown }).tvSearchTerm;
  return typeof term === 'string' ? term : '';
}
