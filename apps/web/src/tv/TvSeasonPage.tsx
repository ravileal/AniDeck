import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toApiError } from '../api/client';
import {
  addAnimeToLibrary,
  currentSeasonWindow,
  fetchSeasonalAnime,
  fetchSeries,
  nextSeasonWindow,
  titleInitials,
  titleMetaCardLabel,
} from '../api/series';
import type { AnimeMetadataDTO, MediaSeason } from '../api/types';
import { useApi } from '../state/useApi';
import { useTvReady } from './TvShellPage';
import { columnOf, gridColumnsOf, useTvFocus } from './useTvFocus';
import type { TvFocus, TvStopMap, TvStopMapRow } from './useTvFocus';

/**
 * `/tv/season` — «Lançamentos» (T51 §3).
 *
 * The rail's fourth item is **not** a section of the library: it is the cour itself. The screen asks
 * the same discovery route the desktop's Temporada tab uses
 * (`GET /api/v1/metadata/season?season=&year=&limit=`) and paints **every** entry the cour lists,
 * whether the tracker has it or not — that is the whole point of the entry. Two consequences shape
 * everything below:
 *
 * - **No popularity filter and no silent cut.** The api asks AniList for the route's own maximum page
 *   (`TV_SEASON_LIMIT`, AniList's `perPage` ceiling) and the screen *pages* through that answer
 *   twelve at a time with an explicit pager. Nothing is dropped because it is not popular, and
 *   nothing is unreachable because it fell past the first screenful.
 * - **Ownership is visible, and the add verb disappears.** The library is read once and joined by
 *   `anilistId`; an entry already tracked paints a «Na biblioteca» badge and has **no** add button,
 *   while an untracked one offers "Adicionar". A successful add joins the set immediately, so the
 *   button goes away the moment the api answered.
 *
 * "Airing today" is `status === 'RELEASING'` — a show whose cour is running. The weekday of its next
 * episode is not a reason to hide it from the season: the desktop's «lançando hoje» filter is a
 * different question, and this screen is the catalogue. The next-cour toggle drops the filter
 * entirely, because nothing in the next cour has started.
 *
 * An entry opens the TV preview (`/tv/anilist/:id`), never the desktop page, and never mints a series
 * row: adding is the explicit second verb here (mode `future`, the same one the desktop season page
 * uses), and the preview remains the place that asks which mode.
 *
 * ## The remote (the screen had none)
 *
 * The viewer watches on a television, so every control on the page has to be a *stop* of the ring,
 * and the ring has to be the project's own (`useTvFocus`, T37 §F2) instead of the browser's Tab
 * order. The screen states its stops as an explicit map — never as DOM order, which is why the
 * header, the wall and the footer can be walked in one gesture:
 *
 * ```
 *   row 0  tabs     ←/→ «Temporada atual» / «Próxima temporada», ↓ into the wall
 *   row 1  wall     ←/→ walk the line, ↑/↓ change line by the *measured* column count
 *                   (↑ on the first line is the tabs, ↓ on the last one is the pager)
 *   row 2  pager    ←/→ Anterior/Próxima, ↑ back to the last line of the wall
 * ```
 *
 * The wall is a `grid` row of the map (`moveOnStopMap`, T51 §3) because it wraps: six posters per
 * line at 1920, four at 1280, three at 900 — the count is read back off the painted
 * `grid-template-columns`, never hard-coded. Paging is respected in both directions: the pager is a
 * stop of its own (a page that a remote cannot turn is the same bug as a button a remote cannot
 * press), and the ring lands back on the wall of the page it just turned. Both pager buttons are
 * stops even when one of them is disabled at an end of the cour — the ring paints where it is, and
 * OK on the disabled verb does nothing, which is the same honesty as the greyed button itself.
 *
 * The one verb that does not fit a grid — "Adicionar", which belongs *inside* one tile — is reached
 * the way the series screen reaches `Baixar` (T40 §4): `→` at the right end of a line enters the
 * action of the tile the ring is on, `←` puts the ring back on the poster, and Enter there adds. The
 * action is a sub-focus of the page (`inAdd`), not a map row: a wall's stop addresses a poster, and
 * only *some* posters have the action. A poster in the middle of a line keeps the shortcut out of
 * reach — `→` there is how the line is walked — and that is not a dead end: OK opens the entry, and
 * the preview is the screen that has always asked how the title joins the library. Every key the
 * page does not claim stays the ring's, and the mouse is untouched — pointerdown moves the ring to
 * the stop under the cursor and the click does the thing, one gesture.
 *
 * Escape and webOS' back key (keyCode 461) leave for the shelf, which is the page one level up.
 */

/**
 * How many entries one request asks for: AniList's own `perPage` ceiling, which the api clamps to.
 * The screen pages the answer instead of pretending the cour is smaller than it is.
 */
export const TV_SEASON_LIMIT = 30;

/** How many tiles one page of the screen paints. */
export const TV_SEASON_PAGE_SIZE = 12;

export type TvSeasonTab = 'current' | 'next';

/** The two halves of the calendar, named the way a viewer reads them. */
export const TV_SEASON_TABS: Readonly<Record<TvSeasonTab, string>> = Object.freeze({
  current: 'Temporada atual',
  next: 'Próxima temporada',
});

/** The tabs in ring order (object key order is an implementation detail of the map above). */
export const TV_SEASON_TAB_IDS: readonly TvSeasonTab[] = Object.freeze<TvSeasonTab[]>([
  'current',
  'next',
]);

const SEASON_LABELS: Record<MediaSeason, string> = {
  WINTER: 'Inverno',
  SPRING: 'Primavera',
  SUMMER: 'Verão',
  FALL: 'Outono',
};

/** The window a tab asks the route for; the calendar is the only clock in the decision. */
export function seasonWindowFor(
  tab: TvSeasonTab,
  now: Date = new Date(),
): {
  season: MediaSeason;
  year: number;
} {
  return tab === 'current' ? currentSeasonWindow(now) : nextSeasonWindow(now);
}

/** `Verão de 2026` — the line under the title. */
export function seasonWindowLabel(window: { season: MediaSeason; year: number }): string {
  return `${SEASON_LABELS[window.season]} de ${window.year}`;
}

/**
 * The entries a tab paints.
 *
 * The current cour keeps only what is on air right now (`RELEASING`): a finished show that AniList
 * still lists in the cour is not «lançando». The next cour keeps everything the route answered —
 * it has not started, so "airing" cannot be the filter.
 */
export function seasonEntries(
  tab: TvSeasonTab,
  entries: readonly AnimeMetadataDTO[],
): AnimeMetadataDTO[] {
  if (tab === 'next') return [...entries];
  return entries.filter((anime) => anime.status === 'RELEASING');
}

/** One page of `entries`, clamped so a shrinking list never paints an empty page. */
export function pageOf<T>(entries: readonly T[], page: number, size = TV_SEASON_PAGE_SIZE): T[] {
  const pages = Math.max(1, Math.ceil(entries.length / size));
  const safe = Math.min(Math.max(page, 0), pages - 1);
  return entries.slice(safe * size, safe * size + size);
}

/* --- the stops of the screen -------------------------------------------------- */

const TAB_ROW = 0;
const GRID_ROW = 1;
const PAGER_ROW = 2;

/** The rows the ring walks, exported so a test reads the same statement the screen uses. */
export const TV_SEASON_STOP_ROWS = Object.freeze({
  tabs: TAB_ROW,
  grid: GRID_ROW,
  pager: PAGER_ROW,
});

/**
 * The explicit stop map of the page (T46 §1's map, extended with a `grid` row by T51 §3).
 *
 * - **tabs**: two stops on one line; ↓ is the wall, ↑ is the top of the screen.
 * - **wall**: `tileCount` posters laid out in lines of the measured column count. ↑ on its first
 *   line is the tabs, ↓ on its last one is the pager — and with a single page there is no pager row
 *   at all, so ↓ simply clamps.
 * - **pager**: `Anterior`/`Próxima`, with ↑ back to the wall and nothing below.
 *
 * Exported as a pure function of what the page holds: no counts are hidden inside the component.
 */
export function tvSeasonStopMap(tileCount: number, pagerCount: number): TvStopMap {
  const rows: TvStopMapRow[] = [
    { axis: 'horizontal', count: TV_SEASON_TAB_IDS.length, down: GRID_ROW },
    {
      axis: 'grid',
      count: Math.max(0, tileCount),
      up: TAB_ROW,
      down: pagerCount > 0 ? PAGER_ROW : undefined,
    },
  ];
  if (pagerCount > 0) rows.push({ axis: 'horizontal', count: pagerCount, up: GRID_ROW });
  return rows;
}

export interface TvSeasonPageProps {
  /**
   * How many posters share a line, when the page must not measure them. Omitted — the app's case —
   * means "read the tracks off the painted wall"; a number exists for the tests, which run in jsdom
   * and therefore have no grid layout to measure (the same escape hatch `TvShelfPage` offers).
   */
  gridColumns?: number;
}

export function TvSeasonPage({ gridColumns }: TvSeasonPageProps = {}): ReactElement {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [tab, setTab] = useState<TvSeasonTab>('current');
  const [page, setPage] = useState(0);
  const [adding, setAdding] = useState<number | null>(null);
  const [added, setAdded] = useState<readonly number[]>([]);
  const [addError, setAddError] = useState<string | null>(null);
  /** The tile whose "Adicionar" action the ring stepped into; `null` while it is on the poster. */
  const [inAdd, setInAdd] = useState<number | null>(null);
  // One clock for the mount: a cour and a calendar day do not change while the screen is open.
  const [now] = useState(() => new Date());
  const ready = useTvReady();

  const cour = seasonWindowFor(tab, now);
  const seasonal = useApi((signal) => fetchSeasonalAnime(cour, { signal }, TV_SEASON_LIMIT), [tab]);
  const library = useApi((signal) => fetchSeries({ signal }));

  /**
   * The shell's splash leaves on the first answer: this screen is a `/tv` destination too, and a
   * viewer who deep-links to /tv/season must not stare at the opening frame for a full second.
   */
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current || seasonal.loading) return;
    reported.current = true;
    ready();
  }, [ready, seasonal.loading]);

  const tracked = useMemo(
    () => new Set((library.data ?? []).map((series) => series.anilistId)),
    [library.data],
  );
  const addedSet = useMemo(() => new Set(added), [added]);

  const entries = useMemo(() => seasonEntries(tab, seasonal.data ?? []), [seasonal.data, tab]);
  const pages = Math.max(1, Math.ceil(entries.length / TV_SEASON_PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  // Memoised: the pointer/keys handlers below close over it, and a fresh array on every render
  // would re-attach the capture listener (and drop a press that lands between the two).
  const visible = useMemo(() => pageOf(entries, safePage), [entries, safePage]);

  /** Whether the tile at `index` of the current page carries the extra verb. */
  const hasAdd = useCallback(
    (index: number): boolean => {
      const anime = visible[index];
      if (anime === undefined) return false;
      return !tracked.has(anime.anilistId) && !addedSet.has(anime.anilistId);
    },
    [addedSet, tracked, visible],
  );

  const handleAdd = useCallback(
    (anime: AnimeMetadataDTO): void => {
      if (adding !== null) return;
      setAdding(anime.anilistId);
      setAddError(null);
      void addAnimeToLibrary(anime.anilistId, 'future').then(
        () => {
          setAdding(null);
          setInAdd(null);
          setAdded((current) =>
            current.includes(anime.anilistId) ? current : [...current, anime.anilistId],
          );
        },
        (reason: unknown) => {
          setAdding(null);
          setAddError(toApiError(reason).message);
        },
      );
    },
    [adding],
  );

  const openPreview = useCallback(
    (anime: AnimeMetadataDTO): void => {
      navigate({ pathname: `/tv/anilist/${anime.anilistId}`, search });
    },
    [navigate, search],
  );

  const emptyLabel =
    tab === 'current'
      ? 'Nenhum anime em exibição nesta temporada.'
      : 'O AniList ainda não listou animes para a próxima temporada.';

  /** How many stops the pager row holds: both buttons when the cour needs more than one page. */
  const pagerStops = pages > 1 ? 2 : 0;

  /* --- the ring -------------------------------------------------------------- */

  /** The section is the page's scrollport (`.tv-home`): that is what the scroll pass moves. */
  const sectionRef = useRef<HTMLElement | null>(null);
  /** The painted wall, whose `grid-template-columns` is the column count of the grid row. */
  const gridRef = useRef<HTMLDivElement | null>(null);

  /**
   * The column count of the wall, read at the moment of the press. A `number` prop wins (tests, and
   * a screen that ever has to pin its layout); otherwise the painted tracks answer, which is what
   * makes the same code correct at 1920, at 1280 and on a rotated phone.
   */
  const columnsForRow = useCallback(
    (row: number): number =>
      row === GRID_ROW ? (gridColumns ?? gridColumnsOf(gridRef.current)) : 1,
    [gridColumns],
  );

  const ringRows = useMemo<readonly number[]>(
    () => [TV_SEASON_TAB_IDS.length, visible.length, pagerStops],
    [pagerStops, visible.length],
  );

  const ringMap = useMemo<TvStopMap>(
    () => tvSeasonStopMap(visible.length, pagerStops),
    [pagerStops, visible.length],
  );

  /**
   * Where the screen opens: the first poster, because the cour is what the viewer came for. With no
   * poster at all (a load, an empty cour) the ring parks on the tab they are on, so the header is
   * still reachable and the screen is never dead.
   */
  const ringInitial = useMemo<TvFocus>(
    () =>
      visible.length > 0
        ? { row: GRID_ROW, index: 0 }
        : { row: TAB_ROW, index: TV_SEASON_TAB_IDS.indexOf(tab) },
    [tab, visible.length],
  );

  const leaveForShelf = useCallback((): void => {
    // The season lives inside the shell, so the shelf is one level up and one known route away.
    navigate({ pathname: '/tv', search });
  }, [navigate, search]);

  const activate = useCallback(
    (focus: TvFocus): void => {
      if (focus.row === TAB_ROW) {
        const id = TV_SEASON_TAB_IDS[focus.index];
        if (id === undefined) return;
        setTab(id);
        setPage(0);
        return;
      }
      if (focus.row === PAGER_ROW) {
        if (focus.index === 0) setPage(Math.max(0, safePage - 1));
        else setPage(Math.min(pages - 1, safePage + 1));
        return;
      }
      const anime = visible[focus.index];
      if (anime !== undefined) openPreview(anime);
    },
    [openPreview, pages, safePage, visible],
  );

  const ring = useTvFocus({
    rows: ringRows,
    columns: columnsForRow,
    map: ringMap,
    // Installed for the whole life of the screen: a press made while the cour is in flight is
    // buffered by the hook and replayed on the first render that has a poster.
    enabled: true,
    initial: ringInitial,
    onActivate: activate,
    onBack: leaveForShelf,
  });

  /**
   * The click's way in (T40 §1): a pointer press picks the stop it landed on and then does the
   * thing, so a mouse and the ring never disagree about what is selected.
   */
  const focusStop = ring.focusOn;

  /**
   * The action inside a tile, and the two keys it owns (S2 pedido 6, T51 §3).
   *
   * A capture listener on `window` runs **before** the ring's own bubble listener, and
   * `stopPropagation` keeps the press from ever reaching it: on the poster, `→` at the right end of
   * a line hands the ring to the tile's `Adicionar`; inside the action, Enter adds, `←` goes back to
   * the poster and `→` has nowhere to go. Every other key (↑/↓ to another line, Escape/461 out of
   * the page) is still the ring's — which is why the clear effect below puts the action away as soon
   * as the ring moves.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (inAdd !== null) {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const anime = visible[inAdd];
          if (anime !== undefined && hasAdd(inAdd)) handleAdd(anime);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInAdd(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      const focused = ring.focused;
      if (event.key !== 'ArrowRight' || focused === null || focused.row !== GRID_ROW) return;
      if (!hasAdd(focused.index)) return;
      // Only the right end of a line hands over: everywhere else `→` walks the wall.
      const width = columnsForRow(GRID_ROW);
      const atLineEnd =
        columnOf(focused.index, width) === width - 1 || focused.index === visible.length - 1;
      if (!atLineEnd) return;
      event.preventDefault();
      event.stopPropagation();
      setInAdd(focused.index);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [columnsForRow, handleAdd, hasAdd, inAdd, ring.focused, visible]);

  /** A move of the ring — or a new page, or the other tab — puts the action away. */
  const focusedRow = ring.focused?.row ?? -1;
  const focusedIndex = ring.focused?.index ?? -1;
  useEffect(() => {
    setInAdd(null);
  }, [focusedIndex, focusedRow, page, tab]);

  /**
   * Keeps the focused stop inside the page's band.
   *
   * The page is its own scrollport (`.tv-home`, `overflow-y: auto`) with `scroll-padding-top`, and
   * the ring focuses with `preventScroll` so the browser never does this itself. `block: 'nearest'`
   * leaves a stop that is already visible exactly where it is, which is what keeps the wall from
   * drifting while the ring walks a line.
   */
  useEffect(() => {
    if (focusedRow < 0) return;
    const card = sectionRef.current?.querySelector<HTMLElement>(
      '[data-tv-card][data-focused="true"]',
    );
    if (card === null || card === undefined) return;
    // jsdom has no layout and no `scrollIntoView`; nothing to scroll, nothing to do.
    if (typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [focusedIndex, focusedRow, visible.length]);

  return (
    <section className="tv-home tv-season" aria-label="Lançamentos" data-tv-season ref={sectionRef}>
      <header className="tv-season-head">
        <div className="tv-season-titles">
          <h2 className="tv-home-heading">Lançamentos</h2>
          <p className="tv-season-subtitle">
            {`${seasonWindowLabel(cour)} · todos os animes da temporada, estejam na biblioteca ou não`}
          </p>
        </div>
        <div className="tv-season-tabs" role="group" aria-label="Temporada">
          {TV_SEASON_TAB_IDS.map((id, index) => (
            <button
              key={id}
              type="button"
              className="tv-season-tab"
              data-tv-card
              data-card-id={`tab:${id}`}
              data-active={tab === id ? 'true' : 'false'}
              data-focused={ring.isFocused(TAB_ROW, index) ? 'true' : 'false'}
              aria-pressed={tab === id}
              ref={ring.registerCard(TAB_ROW, index)}
              onPointerDown={() => focusStop(TAB_ROW, index)}
              onClick={() => {
                focusStop(TAB_ROW, index);
                setTab(id);
                setPage(0);
              }}
            >
              {TV_SEASON_TABS[id]}
            </button>
          ))}
        </div>
      </header>

      {addError === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível adicionar à biblioteca: {addError}
        </p>
      )}

      {seasonal.error === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível carregar a temporada: {seasonal.error.message}
        </p>
      )}

      {seasonal.loading && entries.length === 0 ? (
        <p className="tv-home-status" role="status">
          Carregando…
        </p>
      ) : null}

      {!seasonal.loading && entries.length === 0 ? (
        <p className="tv-home-status" role="status">
          {emptyLabel}
        </p>
      ) : null}

      {visible.length === 0 ? null : (
        <div className="tv-home-grid" data-tv-grid data-tv-season-grid ref={gridRef}>
          {visible.map((anime, index) => {
            const owned = tracked.has(anime.anilistId) || addedSet.has(anime.anilistId);
            const busy = adding === anime.anilistId;
            const meta = titleMetaCardLabel({
              format: anime.format,
              year: anime.year,
              episodesTotal: anime.episodesTotal,
            });
            return (
              <div className="tv-tile-slot tv-season-slot" key={anime.anilistId}>
                <button
                  type="button"
                  className="tv-tile"
                  data-tv-card
                  data-card-id={`season:${anime.anilistId}`}
                  data-owned={owned ? 'true' : 'false'}
                  data-focused={ring.isFocused(GRID_ROW, index) ? 'true' : 'false'}
                  ref={ring.registerCard(GRID_ROW, index)}
                  onPointerDown={() => focusStop(GRID_ROW, index)}
                  onClick={() => {
                    focusStop(GRID_ROW, index);
                    openPreview(anime);
                  }}
                  aria-label={[anime.titleRomaji, meta].filter(Boolean).join(', ')}
                >
                  <span className="tv-tile-thumb">
                    {anime.coverImage === null ? (
                      <span className="tv-tile-initials" aria-hidden="true">
                        {titleInitials(anime.titleRomaji)}
                      </span>
                    ) : (
                      <img src={anime.coverImage} alt="" loading="lazy" />
                    )}
                    {owned ? (
                      <span className="tv-season-owned" data-tv-season-owned>
                        Na biblioteca
                      </span>
                    ) : null}
                  </span>
                  <span className="tv-tile-title">{anime.titleRomaji}</span>
                  <span className="tv-tile-meta">{meta}</span>
                </button>
                {owned ? null : (
                  <button
                    type="button"
                    className="tv-season-add"
                    data-tv-season-add={anime.anilistId}
                    data-focused={inAdd === index ? 'true' : 'false'}
                    disabled={adding !== null && !busy}
                    onClick={() => handleAdd(anime)}
                    aria-label={`Adicionar ${anime.titleRomaji} à biblioteca`}
                  >
                    {busy ? 'Adicionando…' : 'Adicionar'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {pages <= 1 ? null : (
        <nav className="tv-season-pager" aria-label="Páginas da temporada">
          <button
            type="button"
            className="tv-season-page"
            data-tv-card
            data-card-id="pager:back"
            data-focused={ring.isFocused(PAGER_ROW, 0) ? 'true' : 'false'}
            ref={ring.registerCard(PAGER_ROW, 0)}
            disabled={safePage === 0}
            onPointerDown={() => focusStop(PAGER_ROW, 0)}
            onClick={() => {
              focusStop(PAGER_ROW, 0);
              setPage(Math.max(0, safePage - 1));
            }}
          >
            Anterior
          </button>
          <span className="tv-season-page-count" role="status">
            {`Página ${safePage + 1} de ${pages}`}
          </span>
          <button
            type="button"
            className="tv-season-page"
            data-tv-card
            data-card-id="pager:forward"
            data-focused={ring.isFocused(PAGER_ROW, 1) ? 'true' : 'false'}
            ref={ring.registerCard(PAGER_ROW, 1)}
            disabled={safePage >= pages - 1}
            onPointerDown={() => focusStop(PAGER_ROW, 1)}
            onClick={() => {
              focusStop(PAGER_ROW, 1);
              setPage(Math.min(pages - 1, safePage + 1));
            }}
          >
            Próxima
          </button>
        </nav>
      )}
    </section>
  );
}
