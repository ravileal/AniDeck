import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ItemGrid,
  PageHeader,
  useToast,
  ViewSwitcher,
} from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { fetchSeries, setSeriesMonitored } from '../api/series';
import type { SeriesDTO } from '../api/types';
import { toApiError } from '../api/client';
import { useApi } from '../state/useApi';
import { AddSeriesDialog } from './components/AddSeriesDialog';
import { PlusIcon } from './components/galleryIcons';
import { SeriesCard } from './components/SeriesCard';

/**
 * `/` — the tracked-series library (task T7.2).
 *
 * `useApi` owns the load/error/retry cycle; a local copy owns the optimistic monitor toggle, since
 * `useApi` has no setter and a rollback has to restore the exact row the user changed. Every time a
 * reload resolves, the local copy is replaced by the api's answer.
 *
 * The toolbar is a `PageHeader`: the count is the screen's title and its subtitle names what the
 * screen is, while the layout menu and "Adicionar anime" are its actions. The grid, the skeleton
 * cells and the layout menu come from the kit in two modes — Grade (the poster grid, cover first)
 * and Lista (the horizontal rows) — and `ViewSwitcher` remembers the choice between visits.
 */

/** Gap of the gallery grid, equal on both axes so rows and columns breathe the same. */
const GRID_GAP = 20;

export function LibraryPage(): ReactElement {
  const toast = useToast();
  const { data, error, loading, reload } = useApi((signal) => fetchSeries({ signal }));
  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [layout, setLayout] = useState<ItemGridLayout>('grid');
  const [dialogOpen, setDialogOpen] = useState(false);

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

  const handleAdded = useCallback(
    (created: SeriesDTO): void => {
      setDialogOpen(false);
      toast.showToast({ title: 'Adicionado', description: created.titleRomaji, tone: 'success' });
      reload();
    },
    [reload, toast],
  );

  const showInitialLoading = loading && series.length === 0 && error === null;

  const renderSeries = (item: SeriesDTO): ReactElement => (
    <SeriesCard series={item} layout={layout} onToggleMonitored={handleToggleMonitored} />
  );

  return (
    <section className="library-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {series.length > 0 ? (
        <PageHeader
          title={`${series.length} ${series.length === 1 ? 'série' : 'séries'}`}
          subtitle="Biblioteca, lançamentos e fila de downloads"
          actions={
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <ViewSwitcher
                value={layout}
                onChange={handleLayoutChange}
                layouts={['grid', 'list']}
                storageKey="anime-tracker:library-layout"
                labels={{ grid: 'Grade', list: 'Lista' }}
                size="md"
                ariaLabel="Formato da biblioteca"
              />
              <Button leadingIcon={<PlusIcon />} onClick={() => setDialogOpen(true)}>
                Adicionar anime
              </Button>
            </div>
          }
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
                  <Button leadingIcon={<PlusIcon />} onClick={() => setDialogOpen(true)}>
                    Adicionar anime
                  </Button>
                }
              />
            }
          />
        </div>
      ) : null}

      <AddSeriesDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onAdded={handleAdded}
      />
    </section>
  );
}
