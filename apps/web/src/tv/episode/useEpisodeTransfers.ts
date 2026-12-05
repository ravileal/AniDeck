import { useCallback, useEffect, useRef, useState } from 'react';
import { isStale, indexProgress, openQueueStream } from '../../api/queueStream';
import { transferForEpisode } from '../../api/transferJoin';
import type { TransferVerdict } from '../../api/transfer';
import type { QueueItemDTO, TorrentProgressDTO } from '../../api/types';
import { episodeKey } from '../seriesNavigation';
import type { TvEpisode } from '../tvSeriesApi';

/**
 * What the download client really says about every in-flight episode on the screen.
 *
 * Two facts are needed and both are already on the wire (T64): the `queue` frame names the rows
 * (and, through `source.infoHash`, the torrent each one is), and the `download.progress` sample
 * carries Transmission's percent, `rateDownload` and `leftBytes`. `transferForEpisode` owns the
 * join; this hook only keeps the last frame of each kind and re-judges on every arrival.
 *
 * The stream opens only while something can be downloading: a series screen with nothing in flight
 * costs no connection. `clientKnown` is the stream's own freshness — a live hub whose last sample is
 * fresh answers with the client's whole torrent list, so a torrent missing from it proves absence;
 * a dead hub or an old sample proves nothing and the verdict stays `undetermined`.
 *
 * It is a *paint and wording* concern: a row without a sample reads "sem confirmação", never
 * "Baixando" — the state alone never proves a transfer.
 */

type VerdictMap = ReadonlyMap<string, TransferVerdict>;

const NONE: VerdictMap = new Map();

export function useEpisodeTransfers(
  seriesId: number,
  episodes: readonly TvEpisode[],
  enabled: boolean,
): VerdictMap {
  const [verdicts, setVerdicts] = useState<VerdictMap>(NONE);

  // The latest frame of each kind, and the latest episodes: a frame only carries one half of the join.
  const episodesRef = useRef<readonly TvEpisode[]>(episodes);
  episodesRef.current = episodes;
  const queueRef = useRef<readonly QueueItemDTO[]>([]);
  const torrentsRef = useRef<ReadonlyMap<string, TorrentProgressDTO>>(new Map());
  const sampledAtRef = useRef<string | null>(null);
  const hubLiveRef = useRef(false);

  const recompute = useCallback(
    (alive: () => boolean): void => {
      const clientKnown = hubLiveRef.current && !isStale(sampledAtRef.current);
      const next = new Map<string, TransferVerdict>();
      for (const episode of episodesRef.current) {
        const verdict = transferForEpisode(
          queueRef.current,
          torrentsRef.current,
          { seriesId, season: episode.season, number: episode.number },
          clientKnown,
        );
        if (verdict !== null) next.set(episodeKey(episode), verdict);
      }
      if (!alive()) return;
      setVerdicts((current) =>
        current.size === next.size &&
        [...next].every(([key, value]) => {
          const previous = current.get(key);
          return (
            previous !== undefined &&
            previous.kind === value.kind &&
            previous.percent === value.percent
          );
        })
          ? current
          : next,
      );
    },
    [seriesId],
  );

  useEffect(() => {
    if (!enabled) {
      queueRef.current = [];
      torrentsRef.current = new Map();
      sampledAtRef.current = null;
      hubLiveRef.current = false;
      setVerdicts(NONE);
      return;
    }

    let mounted = true;
    const alive = (): boolean => mounted;
    const close = openQueueStream({
      onQueue: (snapshot) => {
        if (!mounted) return;
        queueRef.current = snapshot.items;
        recompute(alive);
      },
      onProgress: (envelope) => {
        if (!mounted) return;
        torrentsRef.current = indexProgress(envelope.payload.torrents);
        sampledAtRef.current = envelope.payload.sampledAt;
        recompute(alive);
      },
      onState: (state) => {
        if (!mounted) return;
        hubLiveRef.current = state === 'live';
        recompute(alive);
      },
    });

    return () => {
      mounted = false;
      close();
    };
  }, [enabled, recompute]);

  // A row that starts downloading after the subscription is up has no frame of its own yet.
  useEffect(() => {
    if (enabled) recompute(() => true);
  }, [enabled, recompute, episodes]);

  return verdicts;
}
