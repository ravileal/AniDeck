import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ListCard,
  ListRow,
  Modal,
  Skeleton,
  Switch,
  useToast,
} from '@ravileal/ui';
import { toApiError } from '../api/client';
import type { ApiError } from '../api/client';
import {
  QUEUE_POLL_INTERVAL_MS,
  cancelQueueItem,
  fetchQueue,
  fetchQueueFiles,
  retryQueueItem,
  selectQueueFiles,
  torrentFileName,
} from '../api/queue';
import { isStale } from '../api/queueStream';
import { formatBytes } from '../api/releases';
import type { QueueItemDTO, TorrentFileDTO } from '../api/types';
import { QueueRow } from './components/QueueRow';
import { useDownloadProgress } from './useDownloadProgress';

/**
 * `/queue` — live download queue (task T7.3, live numbers in T24.1).
 *
 * Polling contract:
 * - `GET /api/v1/queue` runs immediately on mount and then every 3 s while the tab is visible;
 * - the interval is cleared and the in-flight request is aborted on unmount;
 * - `visibilitychange` refreshes as soon as the tab becomes visible again, so a backgrounded tab
 *   never shows a stale state for a whole interval;
 * - a background failure keeps the last list on screen (the user loses nothing); only the initial
 *   load surfaces an error with a Retry.
 *
 * The SSE stream opened once by `useDownloadProgress` adds numbers only: state, actions and the
 * timeline still come from the poll, so a missed frame can never freeze a row mid-state. Staleness
 * is judged here once, against the sample's own timestamp and the upstream state, and passed to
 * every row.
 *
 * Actions are disabled for states the api would reject, and the returned row replaces the local
 * one instead of forcing a full reload — the api's answer is the authoritative state.
 */

type QueueAction = 'retry' | 'cancel';

export function QueuePage(): ReactElement {
  const toast = useToast();
  const progress = useDownloadProgress();
  const progressStale = progress.state !== 'live' || isStale(progress.sampledAt);
  const [items, setItems] = useState<QueueItemDTO[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [generation, setGeneration] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** The row whose pack modal is open; `null` closes it (task T9.20). */
  const [filesFor, setFilesFor] = useState<QueueItemDTO | null>(null);
  const [files, setFiles] = useState<TorrentFileDTO[] | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [wantedFiles, setWantedFiles] = useState<ReadonlySet<number>>(new Set());
  const [applying, setApplying] = useState(false);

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

  /**
   * Live file list of the row whose modal is open. The GET can answer with zero files before
   * Transmission has the metadata, so "loading" and "empty" are distinct states in the modal.
   */
  useEffect(() => {
    if (filesFor === null) {
      setFiles(null);
      setFilesError(null);
      setFilesLoading(false);
      setWantedFiles(new Set());
      return;
    }

    let active = true;
    const controller = new AbortController();
    setFiles(null);
    setFilesError(null);
    setFilesLoading(true);
    setWantedFiles(new Set());

    void fetchQueueFiles(filesFor.id, { signal: controller.signal }).then(
      (list) => {
        if (!active) return;
        setFiles(list);
        setWantedFiles(new Set(list.filter((file) => file.wanted).map((file) => file.index)));
        setFilesLoading(false);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setFilesError(toApiError(reason).message);
        setFilesLoading(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [filesFor]);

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

  const handleFiles = useCallback((item: QueueItemDTO): void => {
    setFilesFor(item);
  }, []);

  const closeFiles = useCallback((): void => {
    setFilesFor(null);
  }, []);

  const toggleFile = useCallback((index: number, checked: boolean): void => {
    setWantedFiles((current) => {
      const next = new Set(current);
      if (checked) next.add(index);
      else next.delete(index);
      return next;
    });
  }, []);

  /** Publish the selection; the api answers 202 and the executor applies it in Transmission. */
  const applySelection = useCallback((): void => {
    if (filesFor === null || applying) return;
    const wanted = [...wantedFiles].sort((left, right) => left - right);
    if (wanted.length === 0) return;

    setApplying(true);
    void selectQueueFiles(filesFor.id, wanted).then(
      (result) => {
        setApplying(false);
        setFilesFor(null);
        toast.showToast({
          title: 'Seleção enviada',
          description: `${result.files.length} arquivos marcados`,
          tone: 'info',
        });
      },
      (reason: unknown) => {
        setApplying(false);
        setFilesFor(null);
        toast.showToast({
          title: 'Não foi possível aplicar a seleção',
          description: toApiError(reason).message,
          tone: 'danger',
        });
      },
    );
  }, [applying, filesFor, toast, wantedFiles]);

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
                onFiles={handleFiles}
                progress={
                  item.source?.infoHash
                    ? progress.torrents.get(item.source.infoHash.toLowerCase())
                    : undefined
                }
                progressStale={progressStale}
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

      <Modal open={filesFor !== null} title="Arquivos do torrent" onClose={closeFiles}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {filesLoading ? (
            <div role="status" aria-label="Carregando arquivos" style={{ display: 'grid', gap: 8 }}>
              {[0, 1, 2].map((row) => (
                <Skeleton key={row} width="100%" height={32} />
              ))}
            </div>
          ) : filesError !== null ? (
            <Alert tone="danger" title="Não foi possível carregar os arquivos">
              {filesError}
            </Alert>
          ) : files !== null && files.length === 0 ? (
            <EmptyState
              title="Nenhum arquivo no torrent"
              description="O Transmission ainda não reportou os arquivos deste pacote."
            />
          ) : files !== null ? (
            <ListCard>
              {files.map((file) => (
                <ListRow key={file.index} borderBottom>
                  <Switch
                    checked={wantedFiles.has(file.index)}
                    onChange={(checked) => toggleFile(file.index, checked)}
                    label={`${torrentFileName(file.name)} · ${formatBytes(file.size)}`}
                  />
                </ListRow>
              ))}
            </ListCard>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button variant="secondary" size="sm" onClick={closeFiles}>
              Fechar
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={applying || files === null || wantedFiles.size === 0}
              onClick={applySelection}
            >
              Aplicar seleção
            </Button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
