import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { useToast } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { useSearchParams } from 'react-router-dom';
import { fetchSeries } from '../api/series';
import type { SeriesDTO } from '../api/types';
import { useApi } from '../state/useApi';
import { AnimeSearchPanel, SUGGESTION_MIN_CHARS } from './components/AnimeSearchPanel';
import { ContinueWatching } from './components/ContinueWatching';
import { SeriesCard } from './components/SeriesCard';
import { RemoveSeriesDialog, SeriesModeModal } from './components/SeriesModeModal';
import type { SeriesModeAction } from './components/SeriesModeModal';
import { LibraryHeader } from './components/library/LibraryHeader';
import { LibraryShelf } from './components/library/LibraryShelf';
import { useCountdownClock } from './components/library/useCountdownClock';
import { useLibraryRemoval } from './components/library/useLibraryRemoval';
import { useStatusFilter } from './components/library/useStatusFilter';

/**
 * `/` — the tracked-series library (T7.2 through T49, one full-width column since T-H6, the
 * search in the header since T-H7).
 *
 * `useApi` owns the load/error/retry cycle; a local copy owns the optimistic changes, since `useApi`
 * has no setter and a removal has to disappear from the list before the next read answers. Every
 * time a reload resolves, the local copy is replaced by the api's answer.
 *
 * The page owns no search state: the header's field writes the term to `?q=`, and the URL is the
 * one term, so an empty query is an unfiltered library. `useStatusFilter` reads and writes
 * `?status=` the same way, and it also hands the page the counts and the list the grid may draw.
 *
 * The screen shows one of two things, never both: while a term is being searched the AniList
 * results **take** the screen, and the library list is not painted at all; with no term the shelf
 * is the screen. Nothing else is stacked under the shelf — the airing cour lives on `/season`, so
 * the library stays its own list.
 *
 * What is left here is composition: the header (`LibraryHeader`), the resume strip
 * (`ContinueWatching`), the shelf (`LibraryShelf`, which decides between the grid and the
 * filtered-empty state), and the two dialogs. The mode dialog's open state stays page-level because
 * `onDone` has to re-read the whole library, and so does the confirmation behind the card's "remove
 * this series" (T44) and its write and toast.
 */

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
  const filter = useStatusFilter(series);
  const [modeSeries, setModeSeries] = useState<SeriesDTO | null>(null);

  const term = searchParams.get('q') ?? '';
  const searching = term.trim().length >= SUGGESTION_MIN_CHARS;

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
      <LibraryHeader counts={filter.counts} layout={layout} onLayoutChange={handleLayoutChange} />

      {searching ? (
        // The search owns the screen while it has a term: the shelf below is not painted, so the
        // results are the page instead of a block stacked over the library.
        <AnimeSearchPanel term={term} />
      ) : (
        <>
          <ContinueWatching series={series} />

          <LibraryShelf
            filter={filter}
            layout={layout}
            loading={loading}
            error={error}
            onRetry={reload}
            renderSeries={renderSeries}
          />
        </>
      )}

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
