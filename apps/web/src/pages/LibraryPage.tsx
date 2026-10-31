import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, Skeleton, useToast } from '@ravileal/ui';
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
 */

const gridStyle = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
  gap: 16,
} as const;

export function LibraryPage(): ReactElement {
  const toast = useToast();
  const { data, error, loading, reload } = useApi((signal) => fetchSeries({ signal }));
  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);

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

  return (
    <section className="library-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {series.length > 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {series.length} {series.length === 1 ? 'série' : 'séries'}
          </h2>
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
        <div
          role="status"
          aria-label="Carregando biblioteca"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
            gap: 16,
          }}
        >
          {[0, 1, 2].map((card) => (
            <div key={card} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Skeleton width="100%" height={260} radius={10} />
              <Skeleton width="80%" height={14} />
              <Skeleton width="55%" height={12} />
            </div>
          ))}
        </div>
      ) : series.length > 0 ? (
        <ul aria-label="Séries acompanhadas" style={gridStyle}>
          {series.map((item) => (
            <li key={item.id} style={{ minWidth: 0 }}>
              <SeriesCard series={item} onToggleMonitored={handleToggleMonitored} />
            </li>
          ))}
        </ul>
      ) : error === null && !loading ? (
        <EmptyState
          title="Nenhuma série na biblioteca"
          description="Adicione um anime pela busca do AniList para começar a acompanhar episódios."
          action={<Button onClick={() => setDialogOpen(true)}>Adicionar anime</Button>}
        />
      ) : null}

      <AddSeriesDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onAdded={handleAdded}
      />
    </section>
  );
}
