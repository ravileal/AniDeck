import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, Skeleton, useToast } from '@ravileal/ui';
import { toApiError } from '../api/client';
import type { ApiError } from '../api/client';
import { QUEUE_POLL_INTERVAL_MS, cancelQueueItem, fetchQueue, retryQueueItem } from '../api/queue';
import type { QueueItemDTO } from '../api/types';
import { QueueRow } from './components/QueueRow';

/**
 * `/queue` — live download queue (task T7.3).
 *
 * Polling contract:
 * - `GET /api/v1/queue` runs immediately on mount and then every 3 s while the tab is visible;
 * - the interval is cleared and the in-flight request is aborted on unmount;
 * - `visibilitychange` refreshes as soon as the tab becomes visible again, so a backgrounded tab
 *   never shows a stale state for a whole interval;
 * - a background failure keeps the last list on screen (the user loses nothing); only the initial
 *   load surfaces an error with a Retry.
 *
 * Actions are disabled for states the api would reject, and the returned row replaces the local
 * one instead of forcing a full reload — the api's answer is the authoritative state.
 */

type QueueAction = 'retry' | 'cancel';

export function QueuePage(): ReactElement {
  const toast = useToast();
  const [items, setItems] = useState<QueueItemDTO[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [generation, setGeneration] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const controller = new AbortController();

    const load = async (initial: boolean): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      try {
        const data = await fetchQueue({ signal: controller.signal });
        if (!active) return;
        setItems(data);
        setError(null);
      } catch (reason) {
        if (!active || controller.signal.aborted) return;
        if (initial) setError(toApiError(reason));
      } finally {
        inFlight = false;
      }
    };

    void load(true);

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(false);
    }, QUEUE_POLL_INTERVAL_MS);

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') void load(false);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controller.abort();
    };
  }, [generation]);

  const runAction = useCallback(
    (kind: QueueAction, item: QueueItemDTO): void => {
      setBusyId(item.id);
      const request = kind === 'retry' ? retryQueueItem(item.id) : cancelQueueItem(item.id);

      void request.then(
        (updated) => {
          setBusyId(null);
          setItems((current) =>
            current === null
              ? current
              : current.map((row) => (row.id === updated.id ? updated : row)),
          );
          toast.showToast({
            title: kind === 'retry' ? 'Tentativa reiniciada' : 'Download cancelado',
            description: `Item ${updated.id.slice(0, 8)}`,
            tone: kind === 'retry' ? 'info' : 'warning',
          });
        },
        (reason: unknown) => {
          setBusyId(null);
          toast.showToast({
            title:
              kind === 'retry' ? 'Não foi possível tentar novamente' : 'Não foi possível cancelar',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        },
      );
    },
    [toast],
  );

  const handleRetry = useCallback(
    (item: QueueItemDTO): void => runAction('retry', item),
    [runAction],
  );
  const handleCancel = useCallback(
    (item: QueueItemDTO): void => runAction('cancel', item),
    [runAction],
  );

  return (
    <section className="queue-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Fila de downloads</h2>
        <Button variant="secondary" size="sm" onClick={() => setGeneration((value) => value + 1)}>
          Atualizar
        </Button>
      </div>

      {/*
        Stated once per screen instead of per row: nothing tracks subtitle translation yet, so the
        queue must not imply a download was or was not translated.
      */}
      <p style={{ margin: 0, fontSize: 12, color: 'var(--ui-text-3)' }}>
        Tradução automática: ainda não rastreada — o pipeline de legendas entra em uma fase
        posterior.
      </p>

      {error !== null ? (
        <Alert
          tone="danger"
          title="Não foi possível carregar a fila"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setGeneration((value) => value + 1)}
            >
              Tentar novamente
            </Button>
          }
        >
          {error.message}
        </Alert>
      ) : null}

      {items === null && error === null ? (
        <div role="status" aria-label="Carregando fila" style={{ display: 'grid', gap: 12 }}>
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} width="100%" height={96} />
          ))}
        </div>
      ) : items !== null && items.length > 0 ? (
        <ul
          aria-label="Itens da fila"
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {items.map((item) => (
            <li key={item.id}>
              <QueueRow
                item={item}
                busy={busyId === item.id}
                onRetry={handleRetry}
                onCancel={handleCancel}
              />
            </li>
          ))}
        </ul>
      ) : items !== null ? (
        <EmptyState
          title="Fila vazia"
          description="Nenhum download em andamento. Escolha um lançamento na página da série."
        />
      ) : null}
    </section>
  );
}
