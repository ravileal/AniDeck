import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ItemGrid,
  PageHeader,
  SearchInput,
  useToast,
  ViewSwitcher,
} from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { addAnime, fetchSeries } from '../api/series';
import type { AddMode } from '../api/series';
import type { AnimeMetadataDTO, SeriesDTO } from '../api/types';
import { useApi } from '../state/useApi';
import { AnimeSearchPanel } from './components/AnimeSearchPanel';
import type { AnimeSearchPanelHandle } from './components/AnimeSearchPanel';
import { SeriesCard } from './components/SeriesCard';
import { SeriesModeModal } from './components/SeriesModeModal';
import type { SeriesModeAction } from './components/SeriesModeModal';

/**
 * `/` — the tracked-series library (task T7.2, search moved inline in T20.2, add moved onto the
 * cover in T21.1, the mode dialog in T26.4).
 *
 * `useApi` owns the load/error/retry cycle; a local copy owns the optimistic changes, since `useApi`
 * has no setter and a removal has to disappear from the list before the next read answers. Every
 * time a reload resolves, the local copy is replaced by the api's answer.
 *
 * The toolbar is a `PageHeader`: the count is the screen's title and its subtitle names what the
 * screen is, while the AniList search and the layout menu are its only actions. The search panel
 * lives below the header, and it is the only place a series is added. The grid, the skeleton cells
 * and the layout menu come from the kit in two modes — Grade (the poster grid, cover first) and
 * Lista (the horizontal rows) — and `ViewSwitcher` remembers the choice between visits.
 *
 * T26.4 adds two page-level responsibilities that must not be per-card: the mode dialog's open
 * state (one dialog at a time, owned here, because `onDone` has to re-read the whole library) and
 * the airing countdown's clock (one interval for the page, so a library of 40 airing shows still
 * costs one timer and one re-render per minute).
 */

/** Gap of the gallery grid, equal on both axes so rows and columns breathe the same. */
const GRID_GAP = 20;

/** The countdown's resolution: a minute is all the label shows, so it is all it needs to tick at. */
const COUNTDOWN_TICK_MS = 60_000;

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
  const [term, setTerm] = useState('');
  const [searching, setSearching] = useState(false);
  const [modeSeries, setModeSeries] = useState<SeriesDTO | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const searchPanelRef = useRef<AnimeSearchPanelHandle>(null);

  const handleLayoutChange = useCallback((next: ItemGridLayout): void => {
    setLayout(next);
  }, []);

  useEffect(() => {
    if (data !== null) setSeries(data);
  }, [data]);

  const ticking = series.some(countsDown);

  useEffect(() => {
    if (!ticking) return;
    // Re-read the clock as soon as there is something to count down to, so a freshly loaded
    // library does not show a stale minute until the first tick.
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);

  const handleOpenMode = useCallback((target: SeriesDTO): void => {
    setModeSeries(target);
  }, []);

  const handleCloseMode = useCallback((): void => {
    setModeSeries(null);
  }, []);

  const handleModeDone = useCallback(
    (action: SeriesModeAction): void => {
      const target = modeSeries;
      setModeSeries(null);

      if (action === 'remove' && target !== null) {
        // The row leaves now: the DELETE already happened, and a list that keeps a removed series
        // until the next read is the one thing the user would call broken.
        setSeries((current) => current.filter((item) => item.id !== target.id));
        toast.showToast({ title: 'Série removida', tone: 'success' });
      } else if (action === 'follow') {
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
    [modeSeries, reload, toast],
  );

  const handleSearchingChange = useCallback((next: boolean): void => {
    setSearching(next);
  }, []);

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    searchPanelRef.current?.submitNow();
  };

  const handleAdd = useCallback(
    async (anime: AnimeMetadataDTO, mode: AddMode): Promise<void> => {
      const created = await addAnime(anime.anilistId, mode);
      setTerm('');
      toast.showToast({ title: 'Adicionado', description: created.titleRomaji, tone: 'success' });
      reload();
    },
    [reload, toast],
  );

  const showInitialLoading = loading && series.length === 0 && error === null;

  const renderSeries = (item: SeriesDTO): ReactElement => (
    <SeriesCard series={item} layout={layout} now={now} onOpenMode={handleOpenMode} />
  );

  return (
    <section className="library-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader
        title={`${series.length} ${series.length === 1 ? 'série' : 'séries'}`}
        subtitle="Biblioteca, lançamentos e fila de downloads"
        actions={
          <div className="library-toolbar">
            <form role="search" className="library-search" onSubmit={handleSearchSubmit}>
              <SearchInput
                value={term}
                onChange={setTerm}
                ariaLabel="Buscar anime no AniList"
                placeholder="Busque um anime (romaji, inglês ou japonês)"
                clearLabel="Limpar busca"
              />
            </form>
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

      {term.trim() !== '' || searching ? (
        <AnimeSearchPanel
          ref={searchPanelRef}
          term={term}
          onAdd={handleAdd}
          onSearchingChange={handleSearchingChange}
        />
      ) : null}

      {error !== null ? (
        <Alert
          tone="danger"
          title="Não foi possível carregar a biblioteca"
          action={
            <Button variant="secondary" size="sm" onClick={reload}>
              Tentar novamente
            </Button>
          }
        >
          {error.message}
        </Alert>
      ) : null}

      {showInitialLoading ? (
        <div role="status" aria-label="Carregando biblioteca">
          <ItemGrid
            items={series}
            layout={layout}
            getKey={(item) => item.id}
            gap={GRID_GAP}
            loading
            renderItem={renderSeries}
          />
        </div>
      ) : series.length > 0 || (error === null && !loading) ? (
        <div role="group" aria-label="Séries acompanhadas">
          <ItemGrid
            items={series}
            layout={layout}
            getKey={(item) => item.id}
            gap={GRID_GAP}
            renderItem={renderSeries}
            empty={
              <EmptyState
                title="Nenhuma série na biblioteca"
                description="Adicione um anime pela busca do AniList para começar a acompanhar episódios."
              />
            }
          />
        </div>
      ) : null}

      <SeriesModeModal series={modeSeries} onClose={handleCloseMode} onDone={handleModeDone} />
    </section>
  );
}
