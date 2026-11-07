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
  fetchQueueSwaps,
  retryQueueItem,
  selectQueueFiles,
  torrentFileName,
} from '../api/queue';
import {
  QUEUE_SWAP_WINDOW_HOURS,
  dominantSwapReason,
  newestSwap,
  queueSwapReasonLabel,
} from '../api/queueSwap';
import { isStale } from '../api/queueStream';
import { formatBytes } from '../api/releases';
import type { QueueItemDTO, QueueSwapReportDTO, TorrentFileDTO } from '../api/types';
import { QueueRow } from './components/QueueRow';
import { TorrentHistoryModal } from './components/TorrentHistoryModal';
import type { TorrentHistoryTarget } from './components/TorrentHistoryModal';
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
 *
 * Swaps (T28.4) arrive as a second, independent read: `GET /queue/swaps?sinceHours=24` runs on mount
 * and after every retry/cancel, and a failed read only logs — the queue list never waits for it. The
 * banner it feeds is dismissible for the session and opens the chain of the newest swap.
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
  /** Recent swaps, read independently of the list (T28.4). */
  const [swaps, setSwaps] = useState<QueueSwapReportDTO | null>(null);
  const [swapsGeneration, setSwapsGeneration] = useState(0);
  /** Dismissal lasts the session, never localStorage: a reload is a fresh look at the queue. */
  const [swapsDismissed, setSwapsDismissed] = useState(false);
  /** The chain the page-level history modal shows; the banner and the rows share the component. */
  const [historyFor, setHistoryFor] = useState<TorrentHistoryTarget | null>(null);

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
   * Recent swaps (T28.4). Independent of the poll on purpose: a slow or failing swaps read must
   * never hold the list the user is watching, so it only logs and the banner simply stays absent.
   */
  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    void fetchQueueSwaps(QUEUE_SWAP_WINDOW_HOURS, { signal: controller.signal }).then(
      (report) => {
        if (active) setSwaps(report);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        console.warn('Falha ao carregar trocas de torrent:', toApiError(reason).message);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [swapsGeneration]);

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
          // A retry or a cancel can produce a swap (the tracker re-evaluates the torrent): the
          // banner is re-read, not guessed.
          setSwapsGeneration((value) => value + 1);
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

  /** "Atualizar" refreshes both reads: the rows and the swap banner. */
  const refreshQueue = useCallback((): void => {
    setGeneration((value) => value + 1);
    setSwapsGeneration((value) => value + 1);
  }, []);

  /** The banner's button opens the chain of the newest swap, whether or not its row is listed. */
  const openNewestHistory = useCallback((): void => {
    const newest = swaps === null ? null : newestSwap(swaps.swaps);
    if (newest === null) return;
    const row = items?.find((entry) => entry.id === newest.downloadId) ?? null;
    setHistoryFor(
      row !== null
        ? {
            queueItemId: row.id,
            seriesTitle: row.series.title,
            season: row.season,
            episodes: row.episodes,
          }
        : {
            queueItemId: newest.downloadId,
            seriesTitle: newest.seriesTitle,
            season: newest.season,
            episodes: newest.episodes,
          },
    );
  }, [items, swaps]);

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

  /*
   * The banner's single line. `count` is the api's total for the window; the dominant reason comes
   * from the swaps it listed. Zero means nothing is rendered at all — no "0 swaps" placeholder.
   */
  const recentSwapCount = swaps?.count ?? 0;
  const dominantReason = swaps === null ? null : dominantSwapReason(swaps.swaps);
  const dominantLabel = dominantReason === null ? null : queueSwapReasonLabel(dominantReason);
  const swapBannerSentence =
    recentSwapCount === 1
      ? '1 download trocou de torrent nas últimas 24 h'
      : `${recentSwapCount} downloads trocaram de torrent nas últimas 24 h`;
  const swapBannerText =
    dominantLabel === null ? swapBannerSentence : `${swapBannerSentence} — ${dominantLabel}`;
  const showSwapBanner =
    !swapsDismissed && recentSwapCount > 0 && swaps !== null && newestSwap(swaps.swaps) !== null;

  return (
    <section className="queue-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Fila de downloads</h2>
        <Button variant="secondary" size="sm" onClick={refreshQueue}>
          Atualizar
        </Button>
      </div>

      {error !== null ? (
        <Alert
          tone="danger"
          title="Não foi possível carregar a fila"
          action={
            <Button variant="secondary" size="sm" onClick={refreshQueue}>
              Tentar novamente
            </Button>
          }
        >
          {error.message}
        </Alert>
      ) : null}

      {showSwapBanner ? (
        <Alert
          tone="info"
          role="status"
          title="Troca de torrent"
          onDismiss={() => setSwapsDismissed(true)}
          dismissLabel="Dispensar"
          action={
            <Button variant="secondary" size="sm" onClick={openNewestHistory}>
              Ver histórico
            </Button>
          }
        >
          {swapBannerText}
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

      {historyFor !== null ? (
        <TorrentHistoryModal target={historyFor} onClose={() => setHistoryFor(null)} />
      ) : null}
    </section>
  );
}
