import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { fetchSeries } from '../api/series';
import { useApi } from '../state/useApi';
import { ShelfStatus } from './shelf-screen/ShelfStatus';
import { ShelfWall } from './shelf-screen/ShelfWall';
import { asTvSeries } from './shelf-screen/wire';
import { shelfRows } from './shelf-screen/rows';
import type { ShelfRows } from './shelf-screen/rows';
import { flatStops } from './shelf-screen/stops';
import type { ShelfId, TvHomeSection } from './shelf-screen/types';
import type { TvEpisode, TvSeriesSummary } from './tvSeriesApi';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';
import { useRailReturn } from './shelf-screen/useRailReturn';
import { useShelfCards, useShelfScroll } from './shelf-screen/useShelfCards';
import { useShelfEpisodes } from './shelf-screen/useShelfEpisodes';
import { useShelfFocus } from './shelf-screen/useShelfFocus';
import { useShelfGrids } from './shelf-screen/useShelfGrids';
import { useShelfKeys } from './shelf-screen/useShelfKeys';
import { useShelfMoves } from './shelf-screen/useShelfMoves';
import { useShelfView } from './shelf-screen/useShelfView';
import { useTvSearch } from './tvSearch';
import { useTvStage } from './tvStage';

/**
 * `/tv` — the 10-foot home (task T37; F5/S3 built the screen, F6/S1 turned all of it into a wall).
 *
 * The screen is one column of three **poster grids**: `Lançando recentemente`, `Continuar
 * assistindo` and `Biblioteca`, in that order, all sharing the same six/four/three tracks and the
 * same 24px gutter. The episode code and the badge live **on the tile**, so the three shelves have
 * one shape instead of three.
 *
 * What this screen is *not*: another data source. It reads the calls the desktop already makes —
 * `GET /api/v1/series` for the library and `GET /api/v1/series/:id/episodes` for the two per-episode
 * facts F5 added (`progress`, `thumbUrl`). Nothing here exists only for the television.
 *
 * Since T51 the search field is **not** on this screen: it lives inside the TV rail (`components/
 * TvRail`), where a 10-foot viewer can reach it without a bar sitting on top of the wall. Since T66 §2
 * the *answers* are this screen's: a query replaces the three shelves with one wall of the same
 * `tv-tile` cards under a «Resultados para …» heading.
 *
 * ## Where the pieces live
 *
 * This file is the composition root — the library read, the one clock, the three sections and the
 * ring — and every rule that can be stated without React is under `shelf-screen/`:
 *
 * - `rows.ts` / `cards.ts` / `hits.ts` — which series lands on which shelf, and why;
 * - `stops.ts` / `useShelfMoves.ts` — the ring's arithmetic over three grids sharing one ring;
 * - `scroll.ts` — the measure-then-scroll pass that keeps a card whole inside the page;
 * - `ShelfWall.tsx` / `TvHomeTile.tsx` / `ShelfStatus.tsx` — the paint, with no decisions in it.
 *
 * ## The artwork
 *
 * Every tile paints `series.coverImage` — AniList's **poster**, ~2:3, the ratio of the box — and
 * never `bannerImage`. A banner is 16:9 art composed for a background; cropping it into 2:3 keeps the
 * middle of the picture, which for a character shot is a nose or a strand of hair (Sakurasou on the
 * sandbox showed exactly that). The api's `SeriesDTO` exposes a single `coverImage` string filled
 * from the *medium* variant, and there is no size-selecting variant in the DTO: a 284px tile upscales
 * a 230px cover slightly. That is a **DTO gap reported, not worked around**.
 *
 * ## The ring, and the cut at the top
 *
 * Focus (a remote has five keys and no pointer): the ring is `focusedId` — a **card id**, never an
 * index, because the sections are live and an index would move under the viewer every time a request
 * answered. ←/→ walk a line of the grid and stop at its edges; ↑/↓ change line on the *measured*
 * column count, and at an edge leave for the section above/below. OK opens the series
 * (`/tv/series/:id`); Escape/461 clears a query and otherwise does nothing (leaving the app is the
 * platform's call).
 *
 * The page keeps its own scrollport (`.tv-home`, `overflow-y: auto`) because neither the browser nor
 * `scrollIntoView` knows about the page's top padding: an element whose `rect.top` is 0 is "visible"
 * to them and completely hidden under it. See `scrollDeltaFor`.
 */

/** The input of `buildSections`: the library, the per-series episodes and the one clock. */
export interface BuildSectionsInput {
  series: readonly TvSeriesSummary[];
  episodesById: Readonly<Record<number, readonly TvEpisode[]>>;
  now: number;
}

/**
 * The three shelves, in the order the viewer asked for. The headings live here because they are
 * what the screen says, not how the rows are chosen (`shelf-screen/rows.ts`).
 */
const SHELF_SECTIONS: ReadonlyArray<{ id: ShelfId; title: string }> = [
  { id: 'recent', title: 'Lançando recentemente' },
  { id: 'continue', title: 'Continuar assistindo' },
  { id: 'library', title: 'Biblioteca' },
];

/**
 * The three sections, in the order the viewer asked for. A section with no card is **left out** —
 * an empty «Continuar assistindo» is the shape of a library nobody has opened yet, and an empty
 * heading is a promise the screen cannot keep. «Biblioteca» holds every series, A–Z, so it is the
 * one section that is only empty when the library is.
 */
export function buildSections({ series, episodesById, now }: BuildSectionsInput): TvHomeSection[] {
  const rows: ShelfRows = shelfRows({ series, episodesById, now });
  const sections: TvHomeSection[] = [];
  for (const shelf of SHELF_SECTIONS) {
    const cards = rows[shelf.id];
    if (cards.length > 0) sections.push({ id: shelf.id, title: shelf.title, cards });
  }
  return sections;
}

/*
 * Everything the screen used to declare itself, re-exported where it moved: importers of
 * `./TvShelfPage` (the suite, the shell, the season screen's notes) keep the same names.
 */
export { CARD_MARGIN, scrollDeltaFor } from './shelf-screen/scroll';
export type { ScrollBand } from './shelf-screen/scroll';
export {
  RECENT_FUTURE_DAYS,
  RECENT_PAST_DAYS,
  continueEpisodeOf,
  recentHitOf,
} from './shelf-screen/hits';
export type { RecentHit } from './shelf-screen/hits';
export {
  dayDistanceLabel,
  episodeCode,
  remainingLabel,
  watchedPercent,
} from './shelf-screen/labels';
export { asTvEpisode, asTvSeries } from './shelf-screen/wire';
export {
  continueCard,
  libraryCard,
  recentCard,
  resultCard,
  sectionCard,
} from './shelf-screen/cards';
export type { TvHomeCard, TvHomeSection, TvSectionId } from './shelf-screen/types';

export interface TvShelfPageProps {
  /**
   * The column count of the grids, when the screen must not measure them. Omitted — the app's case
   * — means "read the tracks off the painted grid"; a number exists for the tests, which run in
   * jsdom and therefore have no layout to measure (the same escape hatch `useTvFocus` offers with
   * its `columns` option).
   */
  gridColumns?: number;
  /**
   * The first listing answered (T46 §4): the shell's splash leaves on this signal. Called once, and
   * never on a later reload — the opening frame belongs to the first paint, not to every refresh.
   */
  onReady?: () => void;
}

export function TvShelfPage({ gridColumns, onReady }: TvShelfPageProps = {}): ReactElement {
  const navigate = useNavigate();
  const { search } = useLocation();
  const stage = useTvStage();
  const tvSearch = useTvSearch();
  const library = useApi((signal) => fetchSeries({ signal }));

  /**
   * The shell's splash leaves on the first answer (T46 §4). A reload of the library (a return from
   * the series screen) does not re-arm it: the ref remembers that this screen already opened once.
   */
  const readyReported = useRef(false);
  useEffect(() => {
    if (library.loading || readyReported.current) return;
    readyReported.current = true;
    onReady?.();
  }, [library.loading, onReady]);

  const series = useMemo<TvSeriesSummary[]>(
    () => (library.data ?? []).map(asTvSeries),
    [library.data],
  );
  const seriesKey = series.map((item) => item.id).join(',');
  const episodesById = useShelfEpisodes(series, seriesKey);

  // ---- sections -----------------------------------------------------------

  // The clock is read once per render pass and never ticks: a section that reshuffles itself while
  // the viewer walks it would be worse than a badge that is one visit old.
  const now = useMemo(() => Date.now(), [seriesKey]);

  const sections = useMemo<TvHomeSection[]>(
    () => buildSections({ series, episodesById, now }),
    [episodesById, now, series],
  );

  const { view, sectionsKey } = useShelfView(sections, tvSearch);

  // ---- the ring -----------------------------------------------------------

  const flat = useMemo(() => flatStops(view), [view]);
  const { focusedId, steered, focusCard } = useShelfFocus({ flat, searchActive: tvSearch.active });
  const { registerGrid, columnsForSection } = useShelfGrids(view, gridColumns);
  const { cardElements, registerCard } = useShelfCards();
  /** The page's own scrollport: `.tv-home`, which is what `scroll-padding` and the pass act on. */
  const scrollerRef = useRef<HTMLElement | null>(null);

  // ---- the verbs ----------------------------------------------------------

  /**
   * OK on a card. A library card opens the TV series page; a search result (T66 §2) opens the TV
   * preview at `/tv/anilist/:id`, which is where adding lives. Only the library writes the shelf's
   * focus memory — a `search:…` stop is not a place the shelf can come back to.
   */
  const activateCard = useCallback(
    (card: { id: string; kind: 'series' | 'result'; href: string | null }): void => {
      steered.current = true;
      if (card.href === null) return;
      // Written before leaving: the series screen hands the same card back on 461. The id is the
      // *section-qualified* one, so the way back lands on the exact card that was opened.
      if (card.kind === 'series') tvFocusMemory.remember(TV_SHELF_FOCUS, card.id);
      // The query travels with the route: `?tv=1` is how a laptop (no webOS user agent) keeps the
      // 10-foot layout, and dropping it on the first OK would hand the series screen the mouse shell.
      navigate({ pathname: card.href, search });
    },
    [navigate, search, steered],
  );

  const activateAt = useCallback(
    (section: number, index: number): void => {
      const card = view[section]?.cards[index];
      if (card !== undefined) activateCard(card);
    },
    [activateCard, view],
  );

  const { handOver } = useRailReturn({
    stage,
    view,
    flat,
    columnsForSection,
    focusCard,
    cardElements,
  });

  const moves = useShelfMoves({
    view,
    flat,
    focusedId,
    columnsForSection,
    stage,
    focusCard,
    activateAt,
    handOver,
  });

  const back = useCallback((): void => {
    if (tvSearch.active) tvSearch.clear();
  }, [tvSearch]);

  useShelfKeys(
    { activate: moves.activate, back, vertical: moves.vertical, horizontal: moves.horizontal },
    () => {
      steered.current = true;
    },
  );

  useShelfScroll({ focusedId, sectionsKey, cardElements, scroller: scrollerRef });

  const loading = library.loading && series.length === 0;
  const empty = !loading && series.length === 0;

  return (
    <section className="tv-home" aria-label="Estante da TV" ref={scrollerRef}>
      {/* The library's own status lines belong to the library: while a query owns the wall they
          would sit above the results talking about a shelf that is not there (T66 §2). */}
      <ShelfStatus error={library.error} loading={loading} empty={empty} hidden={tvSearch.active} />
      <ShelfWall
        view={view}
        focusedId={focusedId}
        registerGrid={registerGrid}
        registerCard={registerCard}
        onActivate={activateAt}
      />
    </section>
  );
}
