import { useCallback, useEffect, useRef, useState } from 'react';
import { indexProgress, openQueueStream } from '../../api/queueStream';
import { downloadPercentFor } from '../../api/series';
import type { QueueItemDTO, TorrentProgressDTO } from '../../api/types';
import { episodeKey } from '../seriesNavigation';
import type { TvEpisode } from '../tvSeriesApi';

/**
 * The download share of every in-flight episode on the screen, from the queue the api pushes (T64).
 *
 * The stream is opened only while something is really downloading: a series screen with nothing in
 * flight costs no connection, which is the same rule the "assistir enquanto baixa" wait follows. Both
 * frames are needed and both are already on the wire — `queue` for the rows (their `source.infoHash`
 * names the torrent), `download.progress` for Transmission's percentage — so nothing here polls and
 * no second request is invented. `downloadPercentFor` owns the join; this hook only keeps the last
 * frame of each kind, keyed by the still's own key.
 *
 * It is a *paint* concern: a row without a sample simply has no ring, and the union's own state says
 * whether anything is in flight at all.
 */

type PercentMap = ReadonlyMap<string, number>;

const NO_PERCENTS: PercentMap = new Map();

export function useDownloadPercents(
  seriesId: number,
  episodes: readonly TvEpisode[],
  enabled: boolean,
): PercentMap {
  const [percents, setPercents] = useState<PercentMap>(NO_PERCENTS);

  // The latest frame of each kind, and the latest episodes: a frame only carries one half of the join.
  const episodesRef = useRef<readonly TvEpisode[]>(episodes);
  episodesRef.current = episodes;
  const queueRef = useRef<readonly QueueItemDTO[]>([]);
  const torrentsRef = useRef<ReadonlyMap<string, TorrentProgressDTO>>(new Map());

  const recompute = useCallback(
    (alive: () => boolean): void => {
      const next = new Map<string, number>();
      for (const episode of episodesRef.current) {
        const percent = downloadPercentFor(queueRef.current, torrentsRef.current, {
          seriesId,
          season: episode.season,
          number: episode.number,
        });
        if (percent !== null) next.set(episodeKey(episode), percent);
      }
      if (!alive()) return;
      setPercents((current) =>
        current.size === next.size && [...next].every(([key, value]) => current.get(key) === value)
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
      setPercents(NO_PERCENTS);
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

  return percents;
}
