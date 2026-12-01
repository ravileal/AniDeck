import type { ReactElement } from 'react';
import { SeasonView } from './season-screen/SeasonView';
import { useSeasonScreen } from './season-screen/useSeasonScreen';
import './tvSeason.css';

/**
 * `/tv/season` — «Lançamentos» (T51 §3), now a lazy list over every cour of the calendar (T63).
 *
 * The rail's fourth item is **not** a section of the library: it is the cour itself. The screen asks
 * the same discovery route the desktop's Temporada tab uses
 * (`GET /api/v1/metadata/season?season=&year=&limit=&page=`) and paints **every** entry the cour
 * lists, whether the tracker has it or not — that is the whole point of the entry.
 *
 * ## No pagination, no cut (T63 §1 and §4)
 *
 * The screen used to fetch the route's ceiling of 30 once and page *that answer* twelve at a time —
 * measured on FALL 2026, a cour of **117** entries ended up as **24** tiles (87 dropped by the
 * request cap, 6 more by a `status === 'RELEASING'` filter). Both cuts are gone:
 *
 * - the route now answers one page of up to 50 (AniList's own `perPage` ceiling) and says whether
 *   the cour continues (`x-season-has-next`), so the screen walks pages **1..n** of the real cour;
 * - nothing is filtered by status any more. A finished show AniList still lists in a cour *belongs*
 *   to the cour; the only filter left is "this season", which is what the request already says.
 *
 * Loading the next page is triggered two ways, because the screen is watched with a remote and with
 * a mouse: the sentinel after the wall is observed (`IntersectionObserver`, so scrolling to the end
 * loads more) and the ring's focus does it too — when the ring reaches the last tile the next page
 * is already in flight. Both go through the same guard, so a page costs exactly one request. When
 * the route answers "no more", the foot says «Fim da temporada» and nothing is asked again.
 *
 * ## Three windows (T63 §2)
 *
 * **Atual** (the calendar cour), **próxima** and **passadas** — the four most recent cours before
 * the current one, as a second row of chips that only exists while «Temporadas passadas» is on.
 * Every window keeps its own pages, its own end-of-list and its own scroll position: leaving a cour
 * halfway down and coming back puts the viewer where they were, which is the difference between a
 * selector and a reload.
 *
 * ## The remote
 *
 * The viewer watches on a television, so every control is a *stop* of the ring, stated as the
 * project's explicit map (`useTvFocus`, T37 §2 / T46 §1) instead of DOM order:
 *
 * ```
 *   row 0  tabs     ←/→ «Temporada atual» / «Próxima temporada» / «Temporadas passadas»
 *   row 1  pasts    ←/→ the four past cours (only while «passadas» is selected)
 *   row 2  wall     ←/→ walk the line, ↑/↓ change line by the *measured* column count
 * ```
 *
 * The pager is gone, and so are its stops: ↓ on the last line of the wall clamps (there is nothing
 * below to page), and reaching the last tile *is* how the remote asks for more.
 *
 * The one verb that does not fit a grid — "Adicionar", which belongs *inside* one tile — is reached
 * the way the series screen reaches `Baixar` (T40 §4): `→` at the right end of a line enters the
 * action of the tile the ring is on, `←` puts the ring back on the poster, and Enter there adds.
 *
 * Escape and webOS' back key (keyCode 461) leave for the shelf, which is the page one level up.
 *
 * ## This file
 *
 * The screen is orchestrated by `season-screen/useSeasonScreen` and painted by
 * `season-screen/SeasonView`; everything the original 870-line component decided lives in
 * `season-screen/`, one concern per module — the calendar (`seasonWindows`), the stop map
 * (`seasonStopMap`), one cour's state (`seasonWindowState`), the pages (`useSeasonWindows`), the one
 * write (`useSeasonAdd`), the two triggers (`useSeasonLazyList`), the ring (`useSeasonRing`), the
 * capture-phase grammar (`seasonKeys`, `useSeasonRail`) and the per-cour offset
 * (`useSeasonScrollMemory`).
 */
export interface TvSeasonPageProps {
  /**
   * How many posters share a line, when the page must not measure them. Omitted — the app's case —
   * means "read the tracks off the painted wall"; a number exists for the tests, which run in
   * jsdom and therefore have no grid layout to measure (the same escape hatch `TvShelfPage` offers).
   */
  gridColumns?: number;
}

export function TvSeasonPage({ gridColumns }: TvSeasonPageProps = {}): ReactElement {
  return <SeasonView {...useSeasonScreen({ gridColumns })} />;
}

/*
 * The screen's vocabulary, re-exported where its callers and its tests already import it: the
 * calendar, the stop graph the remote walks and the page merge. The definitions live in
 * `season-screen/` — this file is the route.
 */
export { TV_SEASON_LIMIT } from './season-screen/useSeasonWindows';
export { TV_SEASON_STOP_ROWS, tvSeasonStopMap } from './season-screen/seasonStopMap';
export { emptyWindow, mergeEntries } from './season-screen/seasonWindowState';
export type { SeasonWindowState } from './season-screen/seasonWindowState';
export {
  TV_SEASON_PAST_COUNT,
  TV_SEASON_TAB_IDS,
  TV_SEASON_TABS,
  pastSeasonWindows,
  sameWindow,
  seasonWindowFor,
  seasonWindowLabel,
  windowKey,
} from './season-screen/seasonWindows';
export type { SeasonWindow, TvSeasonTab } from './season-screen/seasonWindows';
