import { useEffect, useState } from 'react';
import { indexProgress, openQueueStream } from '../api/queueStream';
import type { QueueConnection, QueueProgressState } from '../api/queueStream';
import type { QueueItemDTO, QueueSnapshotDTO, TorrentProgressDTO } from '../api/types';

/**
 * The queue screen's one subscription (tasks T24.1 and T29.1).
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

export function useQueueStream(generation = 0): QueueStream {
  const [queue, setQueue] = useState<QueueSnapshotDTO | null>(null);
  const [torrents, setTorrents] = useState<ReadonlyMap<string, TorrentProgressDTO>>(NO_TORRENTS);
  const [sampledAt, setSampledAt] = useState<string | null>(null);
  const [hub, setHub] = useState<QueueProgressState>('connecting');
  const [connection, setConnection] = useState<QueueConnection>('connecting');

  useEffect(() => {
    let active = true;
    setConnection('connecting');

    const close = openQueueStream({
      onReady: () => {
        if (active) setConnection('open');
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
        if (active) setConnection(next);
      },
    });

    return () => {
      active = false;
      close();
    };
  }, [generation]);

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
