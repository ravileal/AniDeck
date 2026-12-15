import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import './shelf-screen/shelf.css';
import { fetchSeries } from '../api/series';
import { useApi } from '../state/useApi';
import { ShelfPlayPending } from './shelf-screen/ShelfPlayPending';
import { ShelfStatus } from './shelf-screen/ShelfStatus';
import { ShelfWall } from './shelf-screen/ShelfWall';
import { asTvSeries } from './shelf-screen/wire';
import { shelfRows } from './shelf-screen/rows';
import type { ShelfRows } from './shelf-screen/rows';
import { flatStops } from './shelf-screen/stops';
import type { ShelfId, TvHomeSection } from './shelf-screen/types';
import type { TvEpisode, TvSeriesSummary } from './tvSeriesApi';
import { useRailReturn } from './shelf-screen/useRailReturn';
import { useShelfBackdrop } from './shelf-screen/useShelfBackdrop';
import { useShelfBand } from './shelf-screen/useShelfBand';
import { useShelfCards } from './shelf-screen/useShelfCards';
import { useShelfScrollPasses } from './shelf-screen/useShelfScrollPasses';
import { useShelfClock } from './shelf-screen/useShelfClock';
import { useShelfEpisodes } from './shelf-screen/useShelfEpisodes';
import { useShelfFocus } from './shelf-screen/useShelfFocus';
import { useShelfGrids } from './shelf-screen/useShelfGrids';
import { useShelfKeys } from './shelf-screen/useShelfKeys';
import { useShelfMoves } from './shelf-screen/useShelfMoves';
import { useShelfVerbs } from './shelf-screen/useShelfVerbs';
import { useShelfView } from './shelf-screen/useShelfView';
import { useTvSearch } from './tvSearch';
import { useTvStage } from './tvStage';

/**
 * `/tv` — the 10-foot home (task T37; F5/S3 built the screen, F6/S1 turned all of it into a wall).
 *
 * The screen is a **wide band, one carousel and one wall**: «Continue assistindo» (16:9 art across
 * the page, the HUD printed over it, ←/→ paging its entries) on top, then «Lançando recentemente» as
 * a one-line carousel of episode cards (16:9 stills, arrows only while it overflows) and «Biblioteca»
 * as a **vertical grid** of 2:3 posters the page scrolls down, line by line.
 *
 * What this screen is *not*: another data source. It reads the calls the desktop already makes —
 * `GET /api/v1/series` for the library and `GET /api/v1/series/:id/episodes` for the two per-episode
 * facts F5 added (`progress`, `thumbUrl`). Nothing here exists only for the television.
 *
 * Since T51 the search field is **not** on this screen: it lives inside the TV bar (`components/
 * TvTopNav`), where a 10-foot viewer can reach it without a field sitting on top of the wall. Since
 * T66 §2 the *answers* are this screen's: a query replaces the shelves with one wall of the same
 * `tv-tile` cards under a «Resultados para …» heading.
 *
 * ## Where the pieces live
 *
 * This file is the composition root — the library read, the one clock, the sections, the band's
 * pager and the ring — and every rule that can be stated without React is under `shelf-screen/`:
 *
 * - `rows.ts` / `cards.ts` / `hits.ts` — which series lands on which shelf, and why;
 * - `stops.ts` / `useShelfMoves.ts` — the ring's arithmetic over the band, the carousel and the wall;
 * - `scroll.ts` / `rowScroll.ts` — the two measure-then-scroll passes (page and carousel row);
 * - `ContinueBand.tsx` / `EpisodeRow.tsx` / `ShelfSection.tsx` / `TvHomeTile.tsx` — the paint, with
 *   no decisions in it.
 *
 * ## The artwork
 *
 * A `tv-tile` paints `series.coverImage` — AniList's **poster**, ~2:3, the ratio of the box — and
 * never `bannerImage`. A banner is 16:9 art composed for a background; cropping it into 2:3 keeps the
 * middle of the picture, which for a character shot is a nose or a strand of hair (Sakurasou on the
 * sandbox showed exactly that). The two 16:9 paints — the band and the episode card — take
 * `bannerImage` (else the poster); `SeriesDTO` exposes a single `coverImage` string filled from the
 * *medium* variant, and there is no size-selecting variant in the DTO: a 210px tile upscales a 230px
 * cover slightly. That is a **DTO gap reported, not worked around**.
 *
 * ## The ring, and the cut at the top
 *
 * Focus (a remote has five keys and no pointer): the ring is `focusedId` — a **card id**, never an
 * index, because the sections are live and an index would move under the viewer every time a request
 * answered. ←/→ walk a row and stop at its edges; on the band the two keys are its pager (the ring
 * stays on the card) and ↑/↓ leave for the neighbour. ↑ on the first row hands the ring to the bar
 * above; OK opens the series (`/tv/series/:id`); Escape/461 clears a query and otherwise does
 * nothing (leaving the app is the platform's call).
 *
 * The page keeps its own scrollport (`.tv-home`, `overflow-y: hidden`) because neither the browser nor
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
 * The three shelves, in the order the 10-foot pass asked for. The headings live here because they
 * are what the screen says, not how the rows are chosen (`shelf-screen/rows.ts`).
 *
 * `continue` first: the half-watched shows are the wide band at the top, the one thing the viewer
 * opens the TV for. `recent` is the episode carousel, `library` the poster carousel.
 */
const SHELF_SECTIONS: ReadonlyArray<{
  id: ShelfId;
  title: string;
  kind: 'band' | 'episode' | 'row';
}> = [
  { id: 'continue', title: 'Continue assistindo', kind: 'band' },
  { id: 'recent', title: 'Lançando recentemente', kind: 'episode' },
  { id: 'library', title: 'Biblioteca', kind: 'row' },
];

/**
 * The three sections, in the order the viewer asked for. A section with no card is **left out** —
 * an empty heading is a promise the screen cannot keep. «Biblioteca» holds every series, A–Z.
 */
export function buildSections({ series, episodesById, now }: BuildSectionsInput): TvHomeSection[] {
  const rows: ShelfRows = shelfRows({ series, episodesById, now });
  const sections: TvHomeSection[] = [];
  for (const shelf of SHELF_SECTIONS) {
    const cards = rows[shelf.id];
    if (cards.length > 0) {
      sections.push({ id: shelf.id, title: shelf.title, cards, kind: shelf.kind });
    }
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
   * The shell's splash leaves on the first answer (T46 §4). A reload of the library does not re-arm
   * it: the ref remembers that this screen already opened once.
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

  // ---- sections ---------------------------------------------------------

  const now = useShelfClock(seriesKey);

  const sections = useMemo<TvHomeSection[]>(
    () => buildSections({ series, episodesById, now }),
    [episodesById, now, series],
  );

  // ---- the band's pager ----------------------------------------------------

  const band = useShelfBand(sections);
  const { view, sectionsKey } = useShelfView(band.ringSections, tvSearch);

  // ---- the ring -----------------------------------------------------------

  const flat = useMemo(() => flatStops(view), [view]);
  // The banner entry on screen (the band section keeps only the visible card): the initial
  // ring follows it until the viewer's next selection (operator).
  const bannerStop =
    band.ringSections.find((section) => section.kind === 'band')?.cards[0]?.id ?? null;
  const { focusedId, steered, focusCard } = useShelfFocus({
    flat,
    // The field owns the wall (answers or the cour) from the moment it opens, not only once a term
    // stands: nothing on the wall may paint as selected while the caret is in the bar (v7 defects 4/7).
    searchOpen: tvSearch.active || tvSearch.browse,
    ringOwner: stage.ringOwner,
    bannerStop,
  });
  const { registerGrid, columnsForSection } = useShelfGrids(view, gridColumns);
  const { cardElements, registerCard } = useShelfCards();
  /** The page's own scrollport: `.tv-home`, which is what `scroll-padding` and the pass act on. */
  const scrollerRef = useRef<HTMLElement | null>(null);

  /**
   * ←/→ on the band: the next entry, wrapping, with the ring kept on the card it is already on.
   * `steered` is set here because a click on the band's own arrow is the viewer taking the screen
   * too — a later episode read must not pull the ring back to the remembered stop.
   */
  const cycleBand = useCallback(
    (direction: -1 | 1): void => {
      steered.current = true;
      const next = band.advance(direction);
      if (next !== null) focusCard(next.id);
    },
    [band, focusCard, steered],
  );

  // ---- the verbs ----------------------------------------------------------

  const { activateAt, back, pendingPlay } = useShelfVerbs({
    view,
    tvSearch,
    search,
    navigate,
    steered,
  });

  const { handOver } = useRailReturn({
    stage,
    view,
    flat,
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
    cycleBand,
  });

  useShelfKeys(
    { activate: moves.activate, back, vertical: moves.vertical, horizontal: moves.horizontal },
    () => {
      steered.current = true;
    },
  );

  useShelfScrollPasses({ focusedId, sectionsKey, cardElements, scroller: scrollerRef });

  const loading = library.loading && series.length === 0;
  const empty = !loading && series.length === 0;

  /**
   * One selected control at a time (operator's v7 defect 4): while the bar or the search field owns
   * the ring, the wall paints no card. The ring's own state (`focusedId`) is untouched — the stop is
   * still where the viewer left it, and `↓`/`Escape` give it back focused.
   */
  const paintedId = stage.ringOwner === 'grid' ? focusedId : null;

  // The focused card's art becomes the page background (the TV twin of the desktop library
  // hover backdrop): the wide/banner art when there is one, the poster otherwise.
  // The backdrop follows the ring's stop even with the bar owning the ring (never dark behind it).
  const backdropCard =
    view.flatMap((section) => section.cards).find((card) => card.id === (paintedId ?? focusedId)) ??
    null;
  // Persisted (item 1): while the search owns the wall the lookup above misses — the ring's stop
  // is a shelf card and the view is the answers — and the art must not clear behind the bar.
  const backdropArt = useShelfBackdrop(backdropCard?.wide ?? backdropCard?.cover ?? null);

  return (
    <>
      {/* The backdrop is the scroller's sibling, not its child: `.tv-home` wears the edge-fade
          mask, and a fixed child inside a masked scroller is clipped to the scroller's box and
          faded at its edges — the art would vanish from behind the transparent top bar and the
          header would read as a dark strip. As a sibling it stays full-bleed behind the bar
          (the series screen's arrangement) and the scroller's fade dissolves rows into it. */}
      <div
        className="tv-focus-backdrop tv-shelf-backdrop"
        data-testid="tv-focus-backdrop"
        data-visible={backdropArt !== null}
        aria-hidden="true"
        style={{ backgroundImage: backdropArt !== null ? `url("${backdropArt}")` : undefined }}
      />
      <section className="tv-home tv-shelf" aria-label="Estante da TV" ref={scrollerRef}>
        {/* The library's status lines belong to the library: a query — or the cour the field opens on
          — owns the wall (T66 §2; operator's v5 correction 8). */}
        <ShelfStatus
          error={library.error}
          loading={loading}
          empty={empty}
          hidden={tvSearch.active || tvSearch.browse}
        />
        <ShelfWall
          view={view}
          paintedId={paintedId}
          registerGrid={registerGrid}
          registerCard={registerCard}
          onActivate={activateAt}
          columnsFor={columnsForSection}
          band={{ entries: band.entries, index: band.index, onCycle: cycleBand }}
        />
        <ShelfPlayPending pending={pendingPlay} />
      </section>
    </>
  );
}
