import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { Button, EmptyState, PageHeader, useToast, ViewSwitcher } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { useSearchParams } from 'react-router-dom';
import { fetchSeasonalAnime, fetchSeries, seasonWindowFor } from '../api/series';
import type { SeriesDTO } from '../api/types';
import { useApi } from '../state/useApi';
import { AnimeSearchPanel, SUGGESTION_MIN_CHARS } from './components/AnimeSearchPanel';
import { ContinueWatching } from './components/ContinueWatching';
import { SeriesCard } from './components/SeriesCard';
import { RemoveSeriesDialog, SeriesModeModal } from './components/SeriesModeModal';
import type { SeriesModeAction } from './components/SeriesModeModal';
import { LibraryFilters } from './components/library/LibraryFilters';
import type { LibraryStatusFilter } from './components/library/LibraryFilters';
import {
  filterByStatus,
  libraryStatusCounts,
  parseStatusFilter,
} from './components/library/LibraryFilters';
import { LibraryResults } from './components/library/LibraryResults';
import { SeasonAside } from './components/library/SeasonAside';
import { useCountdownClock } from './components/library/useCountdownClock';
import { useLibraryRemoval } from './components/library/useLibraryRemoval';

/**
 * `/` — the tracked-series library (task T7.2, search moved inline in T20.2, add moved onto the
 * cover in T21.1, the mode dialog in T26.4, and T42 split the page into two columns).
 *
 * `useApi` owns the load/error/retry cycle; a local copy owns the optimistic changes, since `useApi`
 * has no setter and a removal has to disappear from the list before the next read answers. Every
 * time a reload resolves, the local copy is replaced by the api's answer.
 *
 * T42 changes the two verbs:
 * - the search input is a **combobox**: its suggestions open the preview and never add;
 * - the grid below it is the full search result, and clicking a card also only opens the preview.
 *   Adding lives on `/anilist/:id`, with the three modes, because that page is where the user reads
 *   what they are adding.
 *
 * T48 moves the input out of this header and into `AppSidebar`, which writes the term to `?q=`.
 * The page therefore owns no search state: it renders the result panel while the URL names a query
 * and shows the whole library otherwise, so the × / Escape in the rail is the whole "limpar tudo"
 * story. There is no sticky header above the content any more — only the sidebar stays put.
 *
 * The page is one full-width column (T-H6): the library, then **Lançando agora** as a strip
 * underneath, the current cour's popular entries from `GET /api/v1/metadata/season`. The strip used
 * to be a second column beside the grid; it now sits below it, so the grid owns the whole measure
 * and the season has as many tiles across as the window allows.
 *
 * T-H1/T-H2 give the header its counts and the shelf its filter. The subtitle is derived from the
 * array already loaded (`1 em exibição · 11 finalizadas · 2 anunciadas`) — the same numbers the pill
 * row prints — and the filter lives in `?status=`, read exactly like `?q=` and written back on every
 * pill press so a reload or a back/forward step lands on the same shelf. Filtering happens here,
 * before `LibraryResults`: the grid only ever receives a list it should draw.
 *
 * The mode dialog's open state (one dialog at a time, owned here, because `onDone` has to re-read
 * the whole library) stays a page-level responsibility, and so do the two columns' states and the
 * countdown's clock (`components/library/`): this file composes them.
 *
 * T44 adds a second dialog with the same ownership: the card's action menu reports "remove this
 * series" and the page owns the confirmation (with the "and the files?" choice), the write and the
 * toast. Removal is no longer a row inside the monitor dialog — the marker monitors, the menu acts.
 *
 * T49 wires the two library actions that were missing: the card's episode menu (download and
 * download-and-watch of one episode) and the "Continuar assistindo" section above the grid, which
 * reads the server's persisted progress. The removal dialog now asks with two explicit items and
 * the toast prints how many files the api actually deleted.
 */

/** `1 finalizada` / `11 finalizadas`: the count and its noun, agreeing in PT-BR. */
const counted = (count: number, singular: string, plural: string): string =>
  `${count} ${count === 1 ? singular : plural}`;

/**
 * The header's subtitle: the three statuses the shelf is read by, in the mockup's order. "em
 * exibição" does not inflect (`1 em exibição`, `2 em exibição`), so it passes the same word twice.
 * A zero still prints — the header is the shelf's census, and a missing line would read as "no
 * such state" rather than "none right now".
 */
const statusSummary = (counts: Record<LibraryStatusFilter, number>): string =>
  [
    counted(counts.releasing, 'em exibição', 'em exibição'),
    counted(counts.finished, 'finalizada', 'finalizadas'),
    counted(counts.announced, 'anunciada', 'anunciadas'),
  ].join(' · ');

/** The empty state's noun per filter, in the singular: "Nenhuma série em exibição". */
const EMPTY_NOUN: Record<Exclude<LibraryStatusFilter, 'all'>, string> = {
  releasing: 'em exibição',
  finished: 'finalizada',
  announced: 'anunciada',
};

/** A `RELEASING` series with a known airing time is the only thing the countdown can render. */
const countsDown = (series: SeriesDTO): boolean =>
  (series.airingStatus ?? null) === 'RELEASING' &&
  typeof series.nextEpisodeAt === 'string' &&
  series.nextEpisodeAt !== '';

export function LibraryPage(): ReactElement {
  const toast = useToast();
  const { data, error, loading, reload } = useApi((signal) => fetchSeries({ signal }));
  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [layout, setLayout] = useState<ItemGridLayout>('grid');
  const [searchParams, setSearchParams] = useSearchParams();
  // T48: the sidebar search writes `?q=`; the URL is the one term the page reads, so "limpar tudo"
  // needs no second state to keep in sync — an empty query is an unfiltered library. T-H2's filter
  // rides the same road: `?status=`, parsed on every render, never mirrored in `useState`.
  const term = searchParams.get('q') ?? '';
  const statusFilter = parseStatusFilter(searchParams.get('status'));
  const [modeSeries, setModeSeries] = useState<SeriesDTO | null>(null);

  const statusCounts = useMemo(() => libraryStatusCounts(series), [series]);
  const visibleSeries = useMemo(() => filterByStatus(series, statusFilter), [series, statusFilter]);

  /**
   * The cour the library is watching: the calendar season plus the year of the airing series when
   * there is one. Recomputed only when the library changes, so the seasonal read does not re-run on
   * every render (and every countdown tick).
   */
  const seasonWindow = useMemo(() => seasonWindowFor(series), [series]);
  const seasonal = useApi(
    (signal) => fetchSeasonalAnime(seasonWindow, { signal }),
    [seasonWindow.season, seasonWindow.year],
  );
  const now = useCountdownClock(series.some(countsDown));

  const removal = useLibraryRemoval({
    onRemoved: (seriesId) => setSeries((current) => current.filter((item) => item.id !== seriesId)),
    onSettled: reload,
    showToast: toast.showToast,
  });

  useEffect(() => {
    if (data !== null) setSeries(data);
  }, [data]);

  const handleLayoutChange = useCallback((next: ItemGridLayout): void => {
    setLayout(next);
  }, []);

  const handleOpenMode = useCallback((target: SeriesDTO): void => {
    setModeSeries(target);
  }, []);

  /**
   * A pill press writes `?status=` and leaves the rest of the query alone, so the rail's term
   * survives a filter change. `setSearchParams` pushes by default, which is what makes back walk
   * the filters; "Todas" is the absence of the parameter, not `status=all`.
   */
  const handleStatusChange = useCallback(
    (next: LibraryStatusFilter): void => {
      const params = new URLSearchParams(searchParams);
      if (next === 'all') params.delete('status');
      else params.set('status', next);
      setSearchParams(params);
    },
    [searchParams, setSearchParams],
  );

  const handleCloseMode = useCallback((): void => {
    setModeSeries(null);
  }, []);

  const handleModeDone = useCallback(
    (action: SeriesModeAction): void => {
      setModeSeries(null);

      if (action === 'follow') {
        toast.showToast({
          title: 'Acompanhando futuros episódios',
          description: 'Os episódios novos entram na fila sozinhos',
          tone: 'success',
        });
      } else if (action === 'add-only') {
        toast.showToast({
          title: 'Série mantida na biblioteca',
          description: 'Sem download e sem acompanhamento',
          tone: 'neutral',
        });
      }
      // `download-all`/`download-rest` already toasted the queue report from the dialog, which is
      // the only place that knows how many episodes the call queued.

      reload();
    },
    [reload, toast],
  );

  const renderSeries = (item: SeriesDTO): ReactElement => (
    <SeriesCard
      series={item}
      layout={layout}
      now={now}
      onOpenMode={handleOpenMode}
      onRemove={removal.open}
      onLibraryChanged={reload}
    />
  );

  return (
    <section className="library-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader
        title="Biblioteca"
        subtitle={statusSummary(statusCounts)}
        actions={
          <div className="library-toolbar">
            <ViewSwitcher
              value={layout}
              onChange={handleLayoutChange}
              layouts={['grid', 'list']}
              storageKey="anime-tracker:library-layout"
              labels={{ grid: 'Grade', list: 'Lista' }}
              size="md"
              ariaLabel="Formato da biblioteca"
            />
          </div>
        }
      />

      <ContinueWatching series={series} />

      {term.trim().length >= SUGGESTION_MIN_CHARS ? <AnimeSearchPanel term={term} /> : null}

      <div
        className="library-columns"
        style={{ display: 'flex', flexDirection: 'column', gap: 24 }}
      >
        <div
          className="library-main"
          style={{
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <LibraryFilters
            value={statusFilter}
            counts={statusCounts}
            onChange={handleStatusChange}
          />

          {statusFilter !== 'all' && visibleSeries.length === 0 && series.length > 0 ? (
            // A filtered shelf with nothing in it must not borrow the grid's "no series at all"
            // empty state: the library is not empty, the filter is.
            <EmptyState
              title={`Nenhuma série ${EMPTY_NOUN[statusFilter]}`}
              description={`A estante tem ${counted(statusCounts.all, 'série', 'séries')} — escolha "Todas" para ver a estante inteira.`}
              action={
                <Button variant="secondary" size="sm" onClick={() => handleStatusChange('all')}>
                  Ver todas
                </Button>
              }
            />
          ) : (
            <LibraryResults
              series={visibleSeries}
              layout={layout}
              loading={loading}
              error={error}
              onRetry={reload}
              renderSeries={renderSeries}
            />
          )}
        </div>
      </div>

      {/* T-H6: the season strip is a full-width sibling of the library, below the grid. */}
      <div className="library-season-strip" style={{ width: '100%' }}>
        <SeasonAside
          season={seasonWindow.season}
          year={seasonWindow.year}
          data={seasonal.data}
          loading={seasonal.loading}
          error={seasonal.error === null ? null : seasonal.error.message}
          onRetry={seasonal.reload}
        />
      </div>

      <SeriesModeModal series={modeSeries} onClose={handleCloseMode} onDone={handleModeDone} />

      <RemoveSeriesDialog
        series={removal.target}
        busy={removal.busy}
        error={removal.error}
        onClose={removal.close}
        onConfirm={removal.confirm}
      />
    </section>
  );
}
