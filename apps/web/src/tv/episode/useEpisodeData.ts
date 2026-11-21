import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ApiError } from '../../api/client';
import type { PlaybackDTO } from '../../api/types';
import { useApi } from '../../state/useApi';
import { fetchEpisodePlayback, fetchTvSeries } from '../tvSeriesApi';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import { mergePlaybackAnswers, playbackFor, playbackIdentities } from '../episodePlayback';
import type { PlaybackAnswer, PlaybackEntry } from '../episodePlayback';

/**
 * Everything the season screen knows about its episodes, in one place
 * (`docs/plans/episode-item-refactor.md`, onda 3).
 *
 * Two rules decide this module, and both are bug reports from the live TV:
 *
 * 1. **A playback answer belongs to an identity, not to an episode id** (`episodePlayback.ts`).
 *    The screen used to keep a map that only grew, so an episode whose file had been deleted kept
 *    the `playable` it had before, and a row with no `Baixar` and no reason appeared. Here the
 *    answer is read for `id:file|live:<queue>` and is only painted while the episode still has that
 *    identity — checked at render time, not only when the read merges.
 * 2. **A mutation invalidates one entry, and only that one.** A delete, a download, a cancel and an
 *    undo all change what one episode's answer should be; dropping the whole map (or re-reading the
 *    season and every answer) is what made the other rows blink out while one was being removed.
 *    `invalidate(id)` forgets that episode's answer and asks it again; every other entry is left
 *    exactly as it was.
 *
 * A read that fails keeps the last answer it had (T74) — one dead request must never blank a season
 * — and an answer that lands for an identity the season has already left is dropped instead of
 * painted (`mergePlaybackAnswers`).
 */

/** The season's episodes, ascending: the list's order is the season's order, whatever the read sent. */
const sortedEpisodes = (episodes: readonly TvEpisode[]): TvEpisode[] =>
  episodes
    .slice()
    .sort((a, b) => (a.season === b.season ? a.number - b.number : a.season - b.season));

/** The identities of a season, in one string, so an effect can depend on the whole set. */
const identitySignature = (identities: ReadonlyMap<number, string>): string =>
  [...identities.entries()].map(([id, key]) => `${id}=${key}`).join(',');

export interface EpisodeData {
  series: TvSeriesDetail | null;
  /** The season in display order. */
  episodes: readonly TvEpisode[];
  /** The answers held, each with the identity it was read for. */
  playbacks: Readonly<Record<number, PlaybackEntry>>;
  /** `episodeId → identity` of the season on screen. */
  identities: ReadonlyMap<number, string>;
  loading: boolean;
  error: ApiError | null;
  /** `true` when every identity of the season has been answered at least once. */
  answered: boolean;
  reload: () => void;
  /** The same read, answered: resolves with the fresh season once it lands (T67). */
  refresh: () => Promise<TvSeriesDetail | null>;
  /** The answer that applies to this episode **right now** — identity included. */
  playbackOf: (episode: Pick<TvEpisode, 'id' | 'hasFile' | 'download'>) => PlaybackDTO | null;
  /** Forget one episode's answer (a mutation changed it) and read that one again. */
  invalidate: (episodeId: number | null) => void;
}

export function useEpisodeData(seriesId: number): EpisodeData {
  const detail = useApi((signal) => fetchTvSeries(seriesId, { signal }), [seriesId]);
  const series = detail.data;

  const episodes = useMemo<TvEpisode[]>(() => sortedEpisodes(series?.episodes ?? []), [series]);
  const identities = useMemo(() => playbackIdentities(episodes), [episodes]);
  const signature = useMemo(() => identitySignature(identities), [identities]);

  const [playbacks, setPlaybacks] = useState<Readonly<Record<number, PlaybackEntry>>>({});
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  /** Bumped by `invalidate`: the read effect looks at the entries again, and only asks what is missing. */
  const [generation, setGeneration] = useState(0);

  const playbacksRef = useRef(playbacks);
  playbacksRef.current = playbacks;
  const identitiesRef = useRef(identities);
  identitiesRef.current = identities;

  useEffect(() => {
    if (signature === '') {
      setAnsweredFor('');
      return;
    }
    /*
     * Only the identities without a usable answer are asked. On the first pass that is the whole
     * season; after `invalidate(id)` it is exactly one episode; after a read that dropped an answer
     * for an identity the episode has already left, it is that one row again.
     */
    const missing = [...identitiesRef.current].filter(
      ([episodeId, key]) => playbacksRef.current[episodeId]?.key !== key,
    );
    if (missing.length === 0) {
      setAnsweredFor(signature);
      return;
    }

    let active = true;
    const controller = new AbortController();
    void Promise.all(
      missing.map(async ([episodeId, key]): Promise<PlaybackAnswer> => {
        try {
          return {
            episodeId,
            key,
            playback: await fetchEpisodePlayback(episodeId, { signal: controller.signal }),
          };
        } catch {
          // A failed read is not an answer: `null` keeps whatever the row already knew (T74).
          return { episodeId, key, playback: null };
        }
      }),
    ).then((answers) => {
      if (!active) return;
      setPlaybacks((current) => mergePlaybackAnswers(current, answers, identitiesRef.current));
      setAnsweredFor(signature);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [generation, signature]);

  const playbackOf = useCallback(
    (episode: Pick<TvEpisode, 'id' | 'hasFile' | 'download'>): PlaybackDTO | null =>
      playbackFor(playbacks, episode),
    [playbacks],
  );

  const invalidate = useCallback((episodeId: number | null): void => {
    if (episodeId === null) return;
    setPlaybacks((current) => {
      if (current[episodeId] === undefined) return current;
      const next = { ...current };
      delete next[episodeId];
      return next;
    });
    setGeneration((current) => current + 1);
  }, []);

  return {
    series,
    episodes,
    playbacks,
    identities,
    loading: detail.loading,
    error: detail.error,
    answered: signature === '' || answeredFor === signature,
    reload: detail.reload,
    refresh: detail.refresh,
    playbackOf,
    invalidate,
  };
}
