import { useEffect, useState } from 'react';
import { indexProgress, openQueueProgressStream } from '../api/queueStream';
import type { QueueProgressState } from '../api/queueStream';
import type { TorrentProgressDTO } from '../api/types';

/**
 * The queue screen's one live-number subscription (task T24.1).
 *
 * The page renders every row from the 3 s poll; this hook adds only the numbers that come from
 * the api's SSE relay. It opens the stream once on mount and closes it on unmount, and a frame
 * that lands after unmount is dropped instead of setting state (React would warn and leak).
 * `sampledAt` is the sample's own timestamp, so the row — not the hook — decides staleness.
 */

export interface DownloadProgress {
  /** Live samples keyed by lowercase infohash; the row joins on `source.infoHash`. */
  torrents: ReadonlyMap<string, TorrentProgressDTO>;
  /** When the api's last sample was taken; `null` until the first snapshot/progress frame. */
  sampledAt: string | null;
  /** `connecting` until the relay is ready, `live` while the upstream hub is, else `down`. */
  state: QueueProgressState;
}

const NO_TORRENTS: ReadonlyMap<string, TorrentProgressDTO> = new Map();

export function useDownloadProgress(): DownloadProgress {
  const [torrents, setTorrents] = useState<ReadonlyMap<string, TorrentProgressDTO>>(NO_TORRENTS);
  const [sampledAt, setSampledAt] = useState<string | null>(null);
  const [state, setState] = useState<QueueProgressState>('connecting');

  useEffect(() => {
    let active = true;

    const close = openQueueProgressStream({
      onProgress: (envelope) => {
        if (!active) return;
        setTorrents(indexProgress(envelope.payload.torrents));
        setSampledAt(envelope.payload.sampledAt);
      },
      onState: (next) => {
        if (!active) return;
        setState(next);
      },
    });

    return () => {
      active = false;
      close();
    };
  }, []);

  return { torrents, sampledAt, state };
}
