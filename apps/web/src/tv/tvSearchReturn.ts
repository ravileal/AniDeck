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

/**
 * A search asked for from a screen that has **no wall** (run anime-tracker-ui-v3).
 *
 * «Buscar» is an item of the bar on every route, but the answers are painted by the shelf's wall —
 * which only `/tv` renders. Pressing `s` (or picking «Buscar») on `/tv/season`, `/tv/series/:id` or a
 * preview used to open a field whose answers had nowhere to land: a dead end on a television with no
 * address bar to escape through.
 *
 * The request is one in-document flag, on purpose: the bar that sees the press unmounts on the way
 * to `/tv`, and the bar that mounts there has to know it owes a field. The same memory as the answer
 * cache above (not storage), and the claim is once — a second mount does not reopen a search nobody
 * asked for.
 */
let searchRequested = false;

/** The bar asks for the field, then navigates to the wall that paints it. */
export function requestTvSearch(): void {
  searchRequested = true;
}

/** The bar on `/tv` answers the request once, in the effect after its first paint. */
export function claimTvSearchRequest(): boolean {
  const requested = searchRequested;
  searchRequested = false;
  return requested;
}

/**
 * Drops a request nobody can answer (run anime-tracker-ui-v3).
 *
 * A bar mounted on a screen with no wall — the series, a preview — calls this: a pending request is
 * the remains of a trip that did not reach `/tv`, and letting it live reopens the field on the next
 * wall the viewer happens to open.
 */
export function discardTvSearchRequest(): void {
  searchRequested = false;
}

/**
 * Where the search was opened from (run anime-tracker-ui-v6, defect 9).
 *
 * «Buscar» is an item of the bar on every route, but the answers live on `/tv`, so opening the
 * field from `/tv/season` (or a series, or a preview) is a trip to the wall. Voltar used to close
 * the field **on the wall**, stranding the viewer one route away from where they started; the
 * origin is the one fact the trip has to carry back, and it is a route string, not storage.
 */
let searchOrigin: string | null = null;

/** The bar records where the field was opened before it takes the viewer to the wall. */
export function rememberSearchOrigin(origin: string): void {
  searchOrigin = origin;
}

/** The origin of the standing search, claimed once: a close is one trip back. */
export function claimSearchOrigin(): string | null {
  const origin = searchOrigin;
  searchOrigin = null;
  return origin;
}

/** `true` while a search owes the viewer a route back. */
export function hasSearchOrigin(): boolean {
  return searchOrigin !== null;
}

/** Drops an origin no close will claim (the trip ended somewhere else, e.g. a preview opened). */
export function discardSearchOrigin(): void {
  searchOrigin = null;
}
