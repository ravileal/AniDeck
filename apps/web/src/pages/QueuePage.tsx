import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, useToast } from '@ravileal/ui';
import { ApiError, api } from '../api/client';
import { isStale } from '../api/queueStream';
import type { QueueItemDTO } from '../api/types';
import { useApi } from '../state/useApi';
import { QueueRow } from './components/QueueRow';
import { TorrentHistoryModal } from './components/TorrentHistoryModal';
import type { TorrentHistoryTarget } from './components/TorrentHistoryModal';
import { QueueFilesModal } from './queue-screen/QueueFilesModal';
import { QueueList } from './queue-screen/QueueList';
import { SwapBanner } from './queue-screen/SwapBanner';
import { historyTargetOf } from './queue-screen/swapBanner';
import { useQueueActions } from './queue-screen/useQueueActions';
import { useQueueFiles } from './queue-screen/useQueueFiles';
import { useRecentSwaps } from './queue-screen/useRecentSwaps';
import { useQueueStream } from './useQueueStream';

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
 * Actions are disabled for states the api would reject, and the row's new state is never patched in
 * by hand: the write produces a `queue` frame and the row follows it.
 *
 * The page owns composition only. `queue-screen/useQueueActions.ts` runs the five writes,
 * `queue-screen/useQueueFiles.ts` owns the pack modal's read and selection, and
 * `queue-screen/useRecentSwaps.ts` the independent swaps banner (T28.4) — a failed swaps read only
 * logs, so the queue list never waits for it.
 */

const pageStyle = { display: 'flex', flexDirection: 'column', gap: 16 } as const;
const headerStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
} as const;

export function QueuePage(): ReactElement {
  const toast = useToast();
  /** Bumped to reopen the stream: that is the resync and the "Atualizar" button (T29.1). */
  const [generation, setGeneration] = useState(0);
  const stream = useQueueStream(generation);
  const swaps = useRecentSwaps();
  const { refresh: refreshSwaps } = swaps;
  const pack = useQueueFiles(toast);
  const actions = useQueueActions(toast, refreshSwaps);
  /** The chain the page-level history modal shows; the banner and the rows share the component. */
  const [historyFor, setHistoryFor] = useState<TorrentHistoryTarget | null>(null);
  /** `IMPORT_MODE` decides whether "Apagar arquivos" exists (T43); a failed read hides nothing. */
  const config = useApi((signal) => api.config({ signal }));

  const items = stream.items;
  const progressStale = stream.hub !== 'live' || isStale(stream.sampledAt);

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

  /** "Atualizar" resyncs both reads: it reopens the stream (fresh rows) and re-reads the banner. */
  const refreshQueue = useCallback((): void => {
    setGeneration((value) => value + 1);
    refreshSwaps();
  }, [refreshSwaps]);

  /**
   * A tab that comes back to the foreground resyncs: it reopens the stream, and the api answers a
   * connect with a fresh list (T29.1). Nothing polls while the tab sits in the background.
   */
  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') return;
      setGeneration((value) => value + 1);
      refreshSwaps();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [refreshSwaps]);

  /** The banner's button opens the chain of the newest swap, whether or not its row is listed. */
  const openNewestHistory = useCallback((): void => {
    if (swaps.facts === null) return;
    setHistoryFor(historyTargetOf(items, swaps.facts.newest));
  }, [items, swaps.facts]);

  const renderRow = (item: QueueItemDTO): ReactElement => (
    <QueueRow
      item={item}
      busy={actions.busyId === item.id}
      onRetry={actions.handlers.onRetry}
      onCancel={actions.handlers.onCancel}
      onJump={actions.handlers.onJump}
      onRemoveQueue={actions.handlers.onRemoveQueue}
      onPause={actions.handlers.onPause}
      onResume={actions.handlers.onResume}
      onDeleteFiles={actions.handlers.onDeleteFiles}
      importMode={config.data?.importMode}
      playerSide={actions.playerSide.has(item.id)}
      onFiles={pack.open}
      progress={
        item.source?.infoHash ? stream.torrents.get(item.source.infoHash.toLowerCase()) : undefined
      }
      progressStale={progressStale}
    />
  );

  return (
    <section className="queue-page" style={pageStyle}>
      <div style={headerStyle}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Fila de downloads</h2>
        <Button variant="secondary" size="sm" onClick={refreshQueue}>
          Atualizar
        </Button>
      </div>

      {error === null ? null : (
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
      )}

      {swaps.facts === null || swaps.dismissed ? null : (
        <SwapBanner
          text={swaps.facts.text}
          onDismiss={swaps.dismiss}
          onHistory={openNewestHistory}
        />
      )}

      <QueueList items={items} failed={error !== null} renderRow={renderRow} />

      <QueueFilesModal
        target={pack.target}
        files={pack.files}
        loading={pack.loading}
        error={pack.error}
        wanted={pack.wanted}
        applying={pack.applying}
        onToggle={pack.toggle}
        onApply={pack.apply}
        onClose={pack.close}
      />

      {historyFor === null ? null : (
        <TorrentHistoryModal target={historyFor} onClose={() => setHistoryFor(null)} />
      )}
    </section>
  );
}
