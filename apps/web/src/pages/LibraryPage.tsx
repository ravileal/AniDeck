import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { PageHeader, useToast, ViewSwitcher } from '@ravileal/ui';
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
 * The page is also two columns on a desktop: the library on the left and **Lançando agora** on the
 * right, the current cour's popular entries from `GET /api/v1/metadata/season`. The split is a
 * wrapping flex row instead of a media query in CSS: when the viewport cannot hold both minimums the
 * aside wraps under the grid, which is the "stacked on narrow screens" the spec asks for and keeps
 * the whole decision in this component.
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

/** Minimum width of the library column; below it (plus the aside) the aside wraps under the grid. */
const LIBRARY_COLUMN_MIN_WIDTH = 560;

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
  const [searchParams] = useSearchParams();
  // T48: the sidebar search writes `?q=`; the URL is the one term the page reads, so "limpar tudo"
  // needs no second state to keep in sync — an empty query is an unfiltered library.
  const term = searchParams.get('q') ?? '';
  const [modeSeries, setModeSeries] = useState<SeriesDTO | null>(null);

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
        title={`${series.length} ${series.length === 1 ? 'série' : 'séries'}`}
        subtitle="Biblioteca, lançamentos e fila de downloads"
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
        style={{ display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}
      >
        <div
          className="library-main"
          style={{
            flex: `1 1 ${LIBRARY_COLUMN_MIN_WIDTH}px`,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <LibraryResults
            series={series}
            layout={layout}
            loading={loading}
            error={error}
            onRetry={reload}
            renderSeries={renderSeries}
          />
        </div>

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
