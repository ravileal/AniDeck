import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { api, type ApiError } from '../../api/client';
import type { EpisodeDTO, QueueItemDTO, SeriesDetailDTO } from '../../api/types';
import { useApi } from '../../state/useApi';
import { useQueueStreamConnection, QUEUE_STREAM_RETRY_MS } from '../queueStreamConnection';
import { isStale } from '../../api/queueStream';
import type { TransferVerdict } from '../../api/transfer';
import { buildProgressFor, buildTransferFor, selectSeasonEpisodes } from './rows';

/**
 * The series detail read, its local copy and the rows derived from it.
 *
 * `useApi` keeps the read (the screen never holds a loading flag of its own), `series` is the local
 * copy a write paints before the api answers (the monitor switch, a removal), and the queue stream
 * supplies the download share the row's play border is filled with (T64). All of it is one hook so
 * the page below is a layout, not a store.
 */
export interface SeriesDetailState {
  series: SeriesDetailDTO | null;
  setSeries: Dispatch<SetStateAction<SeriesDetailDTO | null>>;
  error: ApiError | null;
  loading: boolean;
  /** Re-runs the read, keeping what is on screen while it loads. */
  reload: () => void;
  /** The same read, answered: settles when *that* read has landed (T67). */
  refresh: () => Promise<SeriesDetailDTO | null>;
  isMovie: boolean;
  seasonEpisodes: EpisodeDTO[];
  /** The queue stream's rows; `null` before the first `queue` frame. */
  queueItems: QueueItemDTO[] | null;
  /** `season:number` → download share, for the rows the queue says are in flight. */
  progressFor: ReadonlyMap<string, number>;
  /** `season:number` → the client's verdict on the row's torrent; the badge trusts this, never
   * `status === 'downloading'`, which only means "a queue row covers it". */
  transferFor: ReadonlyMap<string, TransferVerdict>;
}

export function useSeriesDetail(seriesId: number, validId: boolean): SeriesDetailState {
  const { data, error, loading, reload, refresh } = useApi<SeriesDetailDTO | null>(
    (signal) => (validId ? api.getSeries(seriesId, { signal }) : Promise.resolve(null)),
    [seriesId, validId],
  );

  const [series, setSeriesState] = useState<SeriesDetailDTO | null>(null);
  const stream = useQueueStreamConnection(0, QUEUE_STREAM_RETRY_MS);

  useEffect(() => {
    if (data !== null) setSeriesState(data);
  }, [data]);

  const seasonEpisodes = useMemo<EpisodeDTO[]>(() => selectSeasonEpisodes(series), [series]);
  // A sample is proof only while the upstream is live and fresh: a dead hub answers nothing, and
  // silence must not become "the torrent is gone" on the badge.
  const clientKnown = stream.hub === 'live' && !isStale(stream.sampledAt);
  const transferFor = useMemo(
    () => buildTransferFor(series, seasonEpisodes, stream.items, stream.torrents, clientKnown),
    [seasonEpisodes, series, stream.items, stream.torrents, clientKnown],
  );
  // The arc and the badge read the same verdict, so they cannot disagree about a download.
  const progressFor = useMemo(
    () => buildProgressFor(series, seasonEpisodes, stream.items, stream.torrents, clientKnown),
    [seasonEpisodes, series, stream.items, stream.torrents, clientKnown],
  );

  return {
    series,
    setSeries: setSeriesState,
    error,
    loading,
    reload,
    refresh,
    isMovie: series?.format === 'MOVIE',
    seasonEpisodes,
    queueItems: stream.items,
    progressFor,
    transferFor,
  };
}
