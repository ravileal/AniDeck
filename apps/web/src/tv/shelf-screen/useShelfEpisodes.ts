import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { TvEpisode, TvSeriesSummary } from '../tvSeriesApi';
import { asTvEpisode } from './wire';

/**
 * Episodes per series — the only way to know what is recent and what is half-watched, because the
 * list endpoint answers series rows and the per-episode facts live on the episode list.
 *
 * Read once per series, in small batches so ten of them do not open ten sockets at once, and never
 * twice: `loaded` is the ledger of what already answered. The watch for that ledger is a *ref*, not
 * state, so an answer does not re-render the page a second time.
 */

/** How many series are read at once when the home collects episodes. */
export const EPISODE_FANOUT = 4;

type EpisodeMap = Readonly<Record<number, readonly TvEpisode[]>>;

const episodeCache = new Map<number, readonly TvEpisode[]>();

/** Test-only: clear the per-series episodes so suites do not share state. */
export function resetShelfEpisodesCacheForTests(): void {
  episodeCache.clear();
}

/** One batch of ids, each mapped to its rows; a failed read answers an empty list, not a rejection. */
async function readBatch(
  ids: readonly number[],
  signal: AbortSignal,
): Promise<Array<readonly [number, readonly TvEpisode[]]>> {
  return Promise.all(
    ids.map(async (id): Promise<readonly [number, readonly TvEpisode[]]> => {
      try {
        const rows = await api.listEpisodes(id, {}, { signal });
        return [id, rows.map(asTvEpisode)] as const;
      } catch {
        // A series whose episode read failed simply does not claim a section; the library card is
        // still there and the next mount tries again.
        return [id, []] as const;
      }
    }),
  );
}

export interface ShelfEpisodesApi {
  episodesById: EpisodeMap;
  /** True once every current series has been attempted (or there are none). */
  ready: boolean;
  /**
   * Revalidates every series on screen: forgets their ledger entries, reads them again and resolves
   * once the fresh answers are painted (failures resolve too, keeping the empty-list fallback).
   */
  refresh: () => Promise<void>;
}

/**
 * The per-series episode rows, keyed by series id. `seriesKey` (the ids in order) is what says the
 * library changed; `series` itself is read through a ref inside the effect, because the rule that
 * the callback must depend on it would re-run the read on every new array of the same ids.
 */
export function useShelfEpisodes(
  series: readonly TvSeriesSummary[],
  seriesKey: string,
): ShelfEpisodesApi {
  const [episodesById, setEpisodesById] = useState<EpisodeMap>(() =>
    Object.fromEntries(episodeCache),
  );
  const [ready, setReady] = useState(false);
  const [generation, setGeneration] = useState(0);
  const loaded = useRef(new Set<number>(episodeCache.keys()));
  const inFlight = useRef(new Set<number>());
  const seriesRef = useRef(series);
  seriesRef.current = series;
  const waiters = useRef<Array<() => void>>([]);

  const settle = useCallback((): void => {
    const pending = waiters.current;
    waiters.current = [];
    for (const resolve of pending) resolve();
  }, []);

  useEffect(() => {
    const ids = seriesRef.current.map((item) => item.id);
    const missing = ids.filter((id) => !loaded.current.has(id) && !inFlight.current.has(id));
    if (missing.length === 0) {
      setReady(ids.every((id) => loaded.current.has(id)));
      settle();
      return undefined;
    }

    setReady(false);
    const controller = new AbortController();
    for (const id of missing) inFlight.current.add(id);

    void (async (): Promise<void> => {
      const answers: Record<number, readonly TvEpisode[]> = {};
      for (let start = 0; start < missing.length; start += EPISODE_FANOUT) {
        const batch = missing.slice(start, start + EPISODE_FANOUT);
        for (const [id, rows] of await readBatch(batch, controller.signal)) {
          answers[id] = rows;
          if (rows.length > 0) episodeCache.set(id, rows);
          else episodeCache.delete(id);
          if (rows.length > 0 || !controller.signal.aborted) loaded.current.add(id);
        }
      }
      if (controller.signal.aborted) return;
      setEpisodesById((current) => ({ ...current, ...answers }));
      setReady(seriesRef.current.map((item) => item.id).every((id) => loaded.current.has(id)));
      settle();
    })();

    return () => {
      controller.abort();
      for (const id of missing) inFlight.current.delete(id);
    };
  }, [generation, seriesKey, settle]);

  useEffect(() => () => settle(), [settle]);

  const refresh = useCallback((): Promise<void> => {
    for (const item of seriesRef.current) loaded.current.delete(item.id);
    setGeneration((current) => current + 1);
    return new Promise<void>((resolve) => {
      waiters.current.push(resolve);
    });
  }, []);

  return { episodesById, ready, refresh };
}
