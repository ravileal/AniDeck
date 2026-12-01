/** Which tracked series a sweep asks AniList about, and in what order (T10.2). */
import type { Episode, Series } from '../db/types.js';

/** AniList status that can still produce a future episode; every other value is skipped. */
const RELEASING = 'RELEASING';

/** The facts a due decision reads, whichever way the episode list was built. */
export type OwedEpisode = Pick<Episode, 'number' | 'airDate' | 'hasFile' | 'monitored'>;

/** A series worth asking AniList about: still airing, and either due or with unknown state. */
export const isCandidate = (series: Series, now: Date): boolean => {
  if (series.airingStatus !== RELEASING) return false;
  if (series.nextEpisodeAt === null) return true;
  return new Date(series.nextEpisodeAt).getTime() <= now.getTime();
};

/**
 * Cheapest first: unknown state before any known date, then the earliest due episode, then `id` so
 * two runs over an unchanged database pick the same series.
 */
export const compareCandidates = (a: Series, b: Series): number => {
  if (a.nextEpisodeAt === null && b.nextEpisodeAt !== null) return -1;
  if (a.nextEpisodeAt !== null && b.nextEpisodeAt === null) return 1;
  if (a.nextEpisodeAt !== null && b.nextEpisodeAt !== null) {
    const delta = new Date(a.nextEpisodeAt).getTime() - new Date(b.nextEpisodeAt).getTime();
    if (delta !== 0) return delta;
  }
  return a.id - b.id;
};
