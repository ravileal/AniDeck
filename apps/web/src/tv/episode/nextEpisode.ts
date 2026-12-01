import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaybackDTO } from '../../api/types';
import { isPlayablePlayback, playerLabel } from '../seriesNavigation';
import type { PlayerLabel } from '../seriesNavigation';
import { fetchEpisodePlayback, fetchTvSeries } from '../tvSeriesApi';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';

/**
 * "Próximo episódio" (T40 §2), as a plan for the route that is up.
 *
 * The pill exists because the host passes `onNext`, and it must open the *next episode of the
 * series* — the next persisted, aired episode after this one that has something to play — not a
 * no-op. The lookup is why the player route waits for one read before mounting: the library decides
 * at mount time whether to paint the pill at all (`onNext` present or not), so a callback installed
 * after a reader arrives could never make it appear.
 *
 * A missing next episode is not an error: a failed read, a last episode and a season the tracker
 * only half knows all answer `null`, and the pill simply does not appear.
 */

/** What `onNext` opens: the following episode's answer, ready to become a route state. */
export interface NextEpisode {
  playback: PlaybackDTO;
  episodeId: number | null;
  title: PlayerLabel;
}

/** The episodes in the order the screen reads them: season, then number. */
export const orderEpisodes = (episodes: readonly TvEpisode[]): TvEpisode[] =>
  [...episodes].sort((left, right) =>
    left.season === right.season ? left.number - right.number : left.season - right.season,
  );

/** The next persisted, aired episode after `currentId`, or `undefined` when the season ends there. */
export const followingEpisode = (
  ordered: readonly TvEpisode[],
  currentId: number | null,
): TvEpisode | undefined => {
  const at = ordered.findIndex((row) => row.id === currentId);
  if (at < 0) return undefined;
  return ordered.slice(at + 1).find((row) => row.id !== null && row.aired);
};

/** The following episode's playable answer, or `null` when there is nothing (or nothing playable). */
const loadNext = async (
  seriesFor: (id: number) => Promise<TvSeriesDetail>,
  seriesId: number,
  episodeId: number,
): Promise<NextEpisode | null> => {
  try {
    const series = await seriesFor(seriesId);
    const following = followingEpisode(orderEpisodes(series.episodes), episodeId);
    if (following === undefined || following.id === null) return null;
    const playback = await fetchEpisodePlayback(following.id);
    if (playback === null || !isPlayablePlayback(playback)) return null;
    return {
      playback,
      episodeId: following.id,
      // T46 §7: episode first, series after it — the same heading the series screen hands this
      // route when the viewer presses OK on a still, as the two halves the 0.4.0 bar paints.
      title: playerLabel(following.season, following.number, series.titleRomaji),
    };
  } catch {
    return null;
  }
};

/** `key` is what makes a plan for *this* route instead of the previous one. */
interface Plan {
  key: string;
  next: NextEpisode | null;
}

/**
 * The plan for the episode the route is on, or `null` while it is being read.
 *
 * The series read is cached per series, even across episodes: pressing next must not re-read the
 * season. `key` (series + episode) is what makes the plan for *this* route instead of the previous
 * one — the pill navigates to `/tv/play` again with a new state, and the player must not be mounted
 * with the old episode's "next" while the new answer is still being read.
 */
export interface NextEpisodePlan {
  /** `false` until the season's read settled **for this route** — the player waits for it. */
  ready: boolean;
  next: NextEpisode | null;
}

export function useNextEpisode(seriesId: number | null, episodeId: number | null): NextEpisodePlan {
  /** One series read per series, even across episodes. */
  const seriesCache = useRef(new Map<number, Promise<TvSeriesDetail>>());
  const seriesFor = useCallback((id: number): Promise<TvSeriesDetail> => {
    const cached = seriesCache.current.get(id);
    if (cached !== undefined) return cached;
    const request = fetchTvSeries(id).catch((reason: unknown) => {
      seriesCache.current.delete(id);
      throw reason;
    });
    seriesCache.current.set(id, request);
    return request;
  }, []);

  const planKey = `${seriesId ?? 'none'}:${episodeId ?? 'none'}`;
  const [plan, setPlan] = useState<Plan | null>(null);

  useEffect(() => {
    if (seriesId === null || episodeId === null) {
      setPlan({ key: planKey, next: null });
      return;
    }
    let active = true;
    void loadNext(seriesFor, seriesId, episodeId).then((next) => {
      if (active) setPlan({ key: planKey, next });
    });
    return () => {
      active = false;
    };
  }, [episodeId, planKey, seriesFor, seriesId]);

  const ready = plan !== null && plan.key === planKey;
  return { ready, next: ready ? plan.next : null };
}
