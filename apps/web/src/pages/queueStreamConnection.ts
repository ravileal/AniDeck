import { useEffect, useState } from 'react';
import { indexProgress, openQueueStream } from '../api/queueStream';
import type { QueueConnection, QueueProgressState } from '../api/queueStream';
import type { QueueItemDTO, QueueSnapshotDTO, TorrentProgressDTO } from '../api/types';

/**
 * One subscription to the queue stream, shared by the two screens that read it.
 *
 * The page renders *only* from this hook: there is no `GET /api/v1/queue` poll and no timer, so the
 * rows and the numbers arrive on the same connection. The stream opens on mount and closes on
 * unmount, and a frame that lands after unmount is dropped instead of setting state (React would
 * warn and leak). `generation` is the caller's resync handle: a new value closes the connection and
 * opens a new one, which is what "Atualizar" and a returning tab do — the api answers a connect with
 * a fresh list instead of a cached one.
 *
 * Two orderings are handled here rather than in the page:
 *
 * - two `queue` frames can cross around a connect, so the higher `revision` wins and an older list
 *   never overwrites a newer one;
 * - `sampledAt` is the sample's own timestamp, so the row — not the hook — decides staleness.
 */

/** The api's own reconnect ladder (`QUEUE_STREAM_BACKOFF_MS`): the browser waits what the api declares. */
export const QUEUE_STREAM_RETRY_MS = [1000, 2000, 5000] as const;

export interface QueueStream {
  /** The rows; `null` until the first `queue` frame (the page paints a skeleton, not an empty list). */
  items: QueueItemDTO[] | null;
  /** The api's revision of the list on screen; `null` before the first frame. */
  revision: number | null;
  /** When the api read the list on screen. */
  generatedAt: string | null;
  /** Live samples keyed by lowercase infohash; the row joins on `source.infoHash`. */
  torrents: ReadonlyMap<string, TorrentProgressDTO>;
  /** When the api's last sample was taken; `null` until the first snapshot/progress frame. */
  sampledAt: string | null;
  /** The progress upstream: `live` while the hub answers, else `down`. */
  hub: QueueProgressState;
  /** The link to the api: `open` while frames can arrive. */
  connection: QueueConnection;
}

const NO_TORRENTS: ReadonlyMap<string, TorrentProgressDTO> = new Map();

/**
 * Opens the stream and reports it as `QueueStream`.
 *
 * `retryDelayMs` reopens the stream after a transport failure with this ladder (ms; the last value
 * repeats). Omitted, the retry is left to `EventSource`, as the queue page does today.
 */
export function useQueueStreamConnection(
  generation = 0,
  retryDelayMs?: readonly number[],
): QueueStream {
  const [queue, setQueue] = useState<QueueSnapshotDTO | null>(null);
  const [torrents, setTorrents] = useState<ReadonlyMap<string, TorrentProgressDTO>>(NO_TORRENTS);
  const [sampledAt, setSampledAt] = useState<string | null>(null);
  const [hub, setHub] = useState<QueueProgressState>('connecting');
  const [connection, setConnection] = useState<QueueConnection>('connecting');

  useEffect(() => {
    let active = true;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let close: (() => void) | null = null;

    const clearTimer = (): void => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    };

    const scheduleReopen = (): void => {
      // Without a ladder `EventSource` owns the retry: closing the source here would cancel the
      // browser's own reconnect, which is the queue page's behaviour today.
      if (retryDelayMs === undefined || retryDelayMs.length === 0) return;
      // No transport at all (SSR): a timer would reopen into the same absence forever.
      if (typeof EventSource === 'undefined') return;
      // The dead source is closed before the wait, so no half-open socket lingers beside the timer.
      close?.();
      close = null;
      clearTimer();
      const last = retryDelayMs.length - 1;
      const delay = retryDelayMs[Math.min(attempt, last)] ?? 0;
      attempt += 1;
      timer = setTimeout(() => {
        timer = null;
        connect();
      }, delay);
    };

    const connect = (): void => {
      if (!active) return;
      setConnection('connecting');
      close = openQueueStream({
        onReady: () => {
          if (!active) return;
          attempt = 0;
          setConnection('open');
        },
        onQueue: (snapshot) => {
          if (!active) return;
          setQueue((current) =>
            current !== null && snapshot.revision <= current.revision ? current : snapshot,
          );
        },
        onProgress: (envelope) => {
          if (!active) return;
          setTorrents(indexProgress(envelope.payload.torrents));
          setSampledAt(envelope.payload.sampledAt);
        },
        onState: (next) => {
          if (active) setHub(next);
        },
        onConnection: (next) => {
          if (!active) return;
          setConnection(next);
          if (next === 'closed') scheduleReopen();
        },
      });
    };

    connect();

    return () => {
      active = false;
      clearTimer();
      close?.();
      close = null;
    };
  }, [generation, retryDelayMs]);

  return {
    items: queue?.items ?? null,
    revision: queue?.revision ?? null,
    generatedAt: queue?.generatedAt ?? null,
    torrents,
    sampledAt,
    hub,
    connection,
  };
}
