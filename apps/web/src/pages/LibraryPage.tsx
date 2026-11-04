import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ItemGrid,
  PageHeader,
  SearchInput,
  Select,
  useToast,
  ViewSwitcher,
} from '@ravileal/ui';
import type { ItemGridLayout, SelectOption } from '@ravileal/ui';
import { addAnime, fetchSeries, setSeriesMonitored } from '../api/series';
import type { AddMode } from '../api/series';
import type { AnimeMetadataDTO, SeriesDTO } from '../api/types';
import { toApiError } from '../api/client';
import { useApi } from '../state/useApi';
import { AnimeSearchPanel } from './components/AnimeSearchPanel';
import type { AnimeSearchPanelHandle } from './components/AnimeSearchPanel';
import { PlusIcon } from './components/icons';
import { SeriesCard } from './components/SeriesCard';

/**
 * `/` — the tracked-series library (task T7.2, search moved inline in T20.2).
 *
 * `useApi` owns the load/error/retry cycle; a local copy owns the optimistic monitor toggle, since
 * `useApi` has no setter and a rollback has to restore the exact row the user changed. Every time a
 * reload resolves, the local copy is replaced by the api's answer.
 *
 * The toolbar is a `PageHeader`: the count is the screen's title and its subtitle names what the
 * screen is, while the AniList search, the add mode, the layout menu and "Adicionar anime" are its
 * actions. The search panel lives below the header and the add mode is per screen, not a stored
 * setting. The grid, the skeleton cells and the layout menu come from the kit in two modes — Grade
 * (the poster grid, cover first) and Lista (the horizontal rows) — and `ViewSwitcher` remembers the
 * choice between visits.
 */

/** Gap of the gallery grid, equal on both axes so rows and columns breathe the same. */
const GRID_GAP = 20;

const ADD_MODE_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'Baixar tudo' },
  { value: 'future', label: 'Baixar futuros episódios' },
  { value: 'none', label: 'Não monitorar' },
];

export function LibraryPage(): ReactElement {
  const toast = useToast();
  const { data, error, loading, reload } = useApi((signal) => fetchSeries({ signal }));
  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [layout, setLayout] = useState<ItemGridLayout>('grid');
  const [term, setTerm] = useState('');
  const [mode, setMode] = useState<AddMode>('all');
  const [searching, setSearching] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchPanelRef = useRef<AnimeSearchPanelHandle>(null);

  const handleLayoutChange = useCallback((next: ItemGridLayout): void => {
    setLayout(next);
  }, []);

  useEffect(() => {
    if (data !== null) setSeries(data);
  }, [data]);

  const handleToggleMonitored = useCallback(
    (target: SeriesDTO, monitored: boolean): void => {
      // Optimistic: the switch flips now and the PATCH is the confirmation, not the trigger.
      setSeries((current) =>
        current.map((item) => (item.id === target.id ? { ...item, monitored } : item)),
      );

      void setSeriesMonitored(target.id, monitored).then(
        (updated) => {
          setSeries((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        },
        (reason: unknown) => {
          setSeries((current) =>
            current.map((item) =>
              item.id === target.id ? { ...item, monitored: target.monitored } : item,
            ),
          );
          toast.showToast({
            title: 'Não foi possível atualizar',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        },
      );
    },
    [toast],
  );

  const focusSearch = useCallback((): void => {
    searchBoxRef.current?.querySelector('input')?.focus();
  }, []);

  const handleSearchingChange = useCallback((next: boolean): void => {
    setSearching(next);
  }, []);

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    searchPanelRef.current?.submitNow();
  };

  const handleAdd = useCallback(
    async (anime: AnimeMetadataDTO): Promise<void> => {
      const created = await addAnime(anime.anilistId, mode);
      setTerm('');
      toast.showToast({ title: 'Adicionado', description: created.titleRomaji, tone: 'success' });
      reload();
    },
    [mode, reload, toast],
  );

  const showInitialLoading = loading && series.length === 0 && error === null;

  const renderSeries = (item: SeriesDTO): ReactElement => (
    <SeriesCard series={item} layout={layout} onToggleMonitored={handleToggleMonitored} />
  );

  return (
    <section className="library-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader
        title={`${series.length} ${series.length === 1 ? 'série' : 'séries'}`}
        subtitle="Biblioteca, lançamentos e fila de downloads"
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <form role="search" onSubmit={handleSearchSubmit}>
              <div ref={searchBoxRef} style={{ width: 300 }}>
                <SearchInput
                  value={term}
                  onChange={setTerm}
                  ariaLabel="Buscar anime no AniList"
                  placeholder="Busque um anime (romaji, inglês ou japonês)"
                  clearLabel="Limpar busca"
                />
              </div>
            </form>
            <Select
              value={mode}
              onChange={(value) => setMode(value as AddMode)}
              options={ADD_MODE_OPTIONS}
              ariaLabel="O que fazer ao adicionar"
              size="md"
            />
            <ViewSwitcher
              value={layout}
              onChange={handleLayoutChange}
              layouts={['grid', 'list']}
              storageKey="anime-tracker:library-layout"
              labels={{ grid: 'Grade', list: 'Lista' }}
              size="md"
              ariaLabel="Formato da biblioteca"
            />
            <Button leadingIcon={<PlusIcon />} onClick={focusSearch}>
              Adicionar anime
            </Button>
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
                action={
                  <Button leadingIcon={<PlusIcon />} onClick={focusSearch}>
                    Adicionar anime
                  </Button>
                }
              />
            }
          />
        </div>
      ) : null}
    </section>
  );
}
