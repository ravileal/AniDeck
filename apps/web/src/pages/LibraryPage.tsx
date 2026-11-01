import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, ItemGrid, useToast, ViewSwitcher } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { fetchSeries, setSeriesMonitored } from '../api/series';
import type { SeriesDTO } from '../api/types';
import { toApiError } from '../api/client';
import { useApi } from '../state/useApi';
import { AddSeriesDialog } from './components/AddSeriesDialog';
import { SeriesCard } from './components/SeriesCard';

/**
 * `/` — the tracked-series library (task T7.2).
 *
 * `useApi` owns the load/error/retry cycle; a local copy owns the optimistic monitor toggle, since
 * `useApi` has no setter and a rollback has to restore the exact row the user changed. Every time a
 * reload resolves, the local copy is replaced by the api's answer.
 *
 * The grid, the layout menu and the skeleton cells come from the kit, in three modes: Grade (the
 * kit's fixed grid), Lista (the kit's one-column list) and Adaptativa (the kit's adaptive mosaic,
 * which reads the container for the column count). `ViewSwitcher` remembers the choice between
 * visits.
 */

/**
 * Adaptive-mosaic bounds: the narrowest column the cards stay readable in, and a ceiling so a very
 * wide window does not stretch the grid past six columns. The row track stays at the kit's 4px.
 */
const ADAPTIVE_MIN_COLUMN_WIDTH = 220;
const ADAPTIVE_MAX_COLUMNS = 6;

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
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {series.length} {series.length === 1 ? 'série' : 'séries'}
          </h2>
          <ViewSwitcher
            value={layout}
            onChange={handleLayoutChange}
            layouts={['grid', 'list', 'adaptive']}
            storageKey="anime-tracker:library-layout"
            labels={{ grid: 'Grade', list: 'Lista', adaptive: 'Adaptativa' }}
            ariaLabel="Formato da biblioteca"
            style={{ marginLeft: 'auto' }}
          />
          <Button onClick={() => setDialogOpen(true)}>Adicionar anime</Button>
        </div>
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
            gap={16}
            minColumnWidth={ADAPTIVE_MIN_COLUMN_WIDTH}
            maxColumns={ADAPTIVE_MAX_COLUMNS}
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
            gap={16}
            minColumnWidth={ADAPTIVE_MIN_COLUMN_WIDTH}
            maxColumns={ADAPTIVE_MAX_COLUMNS}
            renderItem={renderSeries}
            empty={
              <EmptyState
                title="Nenhuma série na biblioteca"
                description="Adicione um anime pela busca do AniList para começar a acompanhar episódios."
                action={<Button onClick={() => setDialogOpen(true)}>Adicionar anime</Button>}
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
