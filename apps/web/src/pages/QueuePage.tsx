import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { ApiError, api, toApiError } from '../api/client';
import {
  cancelQueueItem,
  deleteQueueFiles,
  fetchQueueFiles,
  fetchQueueSwaps,
  pauseQueueItem,
  resumeQueueItem,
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
import { useQueueStream } from './useQueueStream';
import { useApi } from '../state/useApi';

/**
 * `/queue` — live download queue (task T7.3, live rows and numbers in T29.1).
 *
 * Live contract:
 * - the rows and the numbers both arrive on the one SSE connection `useQueueStream` opens; there is
 *   no `GET /api/v1/queue` poll and no timer in the tab;
 * - the api pushes a fresh list after every change, so a row moves when the tracker says it moved —
 *   not up to three seconds later;
 * - a lost connection keeps the last list on screen (`EventSource` retries by itself); only a
 *   connection that never delivers a list surfaces an error with a Retry;
 * - `visibilitychange` resyncs a tab that comes back to the foreground, so a backgrounded tab never
 *   shows a state the tracker already left.
 *
 * Actions are disabled for states the api would reject. The row's new state is not patched in by
 * hand: the write itself produces a `queue` frame, and the row follows it — one source of truth for
 * what the api believes.
 *
 * Swaps (T28.4) arrive as an independent read: `GET /queue/swaps?sinceHours=24` runs on mount, after
 * every retry/cancel and on a resync, and a failed read only logs — the queue list never waits for
 * it. The banner it feeds is dismissible for the session and opens the chain of the newest swap.
 *
 * T43 adds the download controls: Pausar/Retomar hit the client through the api and leave the row's
 * state alone, Apagar arquivos cleans the payload of a settled row, and the page reads `/config`
 * once to know whether `IMPORT_MODE=hardlink` forbids that cleanup. A pause the api refuses with
 * `player_side_download` marks the row: the button disappears instead of being offered again.
 */

type QueueAction = 'retry' | 'cancel' | 'pause' | 'resume' | 'deleteFiles';

/** Toast copy per action, kept out of the handler so the five cases stay readable. */
const ACTION_DONE: Readonly<Record<QueueAction, string>> = {
  retry: 'Tentativa reiniciada',
  cancel: 'Download cancelado',
  pause: 'Download pausado',
  resume: 'Download retomado',
  deleteFiles: 'Arquivos apagados',
};

const ACTION_FAILED: Readonly<Record<QueueAction, string>> = {
  retry: 'Não foi possível tentar novamente',
  cancel: 'Não foi possível cancelar',
  pause: 'Não foi possível pausar',
  resume: 'Não foi possível retomar',
  deleteFiles: 'Não foi possível apagar os arquivos',
};

const ACTION_TONE: Readonly<Record<QueueAction, 'info' | 'warning'>> = {
  retry: 'info',
  cancel: 'warning',
  pause: 'info',
  resume: 'info',
  deleteFiles: 'warning',
};

export function QueuePage(): ReactElement {
  const toast = useToast();
  /** Bumped to reopen the stream: that is the resync and the "Atualizar" button (T29.1). */
  const [generation, setGeneration] = useState(0);
  const stream = useQueueStream(generation);
  const progressStale = stream.hub !== 'live' || isStale(stream.sampledAt);
  const items = stream.items;
  /*
   * Only a connection that never delivered a list is an error: once rows are on screen a dropped
   * connection is a pause, not a failure, and `EventSource` is already retrying behind it.
   */
  const error = useMemo<ApiError | null>(
    () =>
      stream.connection === 'closed' && stream.items === null
        ? new ApiError(0, 'stream_closed', 'A conexão com a fila caiu. Tentando novamente…')
        : null,
    [stream.connection, stream.items],
  );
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
  /** `IMPORT_MODE` decides whether "Apagar arquivos" exists (T43); a failed read hides nothing. */
  const config = useApi((signal) => api.config({ signal }));
  /** Rows the api answered `player_side_download` for: Pausar is hidden for them (T43). */
  const [playerSide, setPlayerSide] = useState<ReadonlySet<string>>(new Set());

  /**
   * A tab that comes back to the foreground resyncs: it reopens the stream, and the api answers a
   * connect with a fresh list (T29.1). Nothing polls while the tab sits in the background.
   */
  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') return;
      setGeneration((value) => value + 1);
      setSwapsGeneration((value) => value + 1);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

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
      const request: Promise<unknown> =
        kind === 'retry'
          ? retryQueueItem(item.id)
          : kind === 'cancel'
            ? cancelQueueItem(item.id)
            : kind === 'pause'
              ? pauseQueueItem(item.id)
              : kind === 'resume'
                ? resumeQueueItem(item.id)
                : deleteQueueFiles(item.id);

      void request.then(
        () => {
          setBusyId(null);
          /*
           * The row's new state is not patched in by hand: the write announced itself and the api
           * is already pushing the rebuilt list. A retry or a cancel can also produce a swap (the
           * tracker re-evaluates the torrent), so the banner is re-read there; pausing, resuming
           * and deleting the payload never swap anything.
           */
          if (kind === 'retry' || kind === 'cancel') setSwapsGeneration((value) => value + 1);
          toast.showToast({
            title: ACTION_DONE[kind],
            description: `Item ${item.id.slice(0, 8)}`,
            tone: ACTION_TONE[kind],
          });
        },
        (reason: unknown) => {
          setBusyId(null);
          const error = toApiError(reason);
          /*
           * The player's own client carries this download (T43): the api refused the pause because
           * stopping the tracker's copy would stop nothing. Remember it so the button disappears —
           * the rule is "hide instead of pretending", not "offer and fail again".
           */
          if (kind === 'pause' && error.code === 'player_side_download') {
            setPlayerSide((current) => new Set(current).add(item.id));
            toast.showToast({
              title: 'Este download está no player',
              description:
                'O player baixa este torrent por conta própria, então não há o que pausar na fila.',
              tone: 'warning',
            });
            return;
          }
          toast.showToast({
            title: ACTION_FAILED[kind],
            description: error.message,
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
  const handlePause = useCallback(
    (item: QueueItemDTO): void => runAction('pause', item),
    [runAction],
  );
  const handleResume = useCallback(
    (item: QueueItemDTO): void => runAction('resume', item),
    [runAction],
  );
  const handleDeleteFiles = useCallback(
    (item: QueueItemDTO): void => runAction('deleteFiles', item),
    [runAction],
  );

  /** "Atualizar" resyncs both reads: it reopens the stream (fresh rows) and re-reads the banner. */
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
                onPause={handlePause}
                onResume={handleResume}
                onDeleteFiles={handleDeleteFiles}
                importMode={config.data?.importMode}
                playerSide={playerSide.has(item.id)}
                onFiles={handleFiles}
                progress={
                  item.source?.infoHash
                    ? stream.torrents.get(item.source.infoHash.toLowerCase())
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
