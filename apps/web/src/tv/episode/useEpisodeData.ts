import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ApiError } from '../../api/client';
import type { PlaybackDTO } from '../../api/types';
import { useApi } from '../../state/useApi';
import { fetchEpisodePlayback, fetchTvSeries } from '../tvSeriesApi';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import {
  episodePlaybackKey,
  mergePlaybackAnswers,
  playbackFor,
  playbackIdentities,
} from '../episodePlayback';
import type { PlaybackAnswer, PlaybackEntry } from '../episodePlayback';

/**
 * Everything the season screen knows about its episodes, in one place
 * (`docs/plans/episode-item-refactor.md`, onda 3).
 *
 * Three rules decide this module, and all three are bug reports from the live TV:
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
 * 3. **A read that fails is not an answer** (T83 §1). The reviewed bundle marked the season answered
 *    even when a read came back `null`, so 87 rows of one measured load stayed wrong — the row was
 *    painted from a refusal that never happened — until the viewer reloaded the page. Here a failed
 *    read leaves its identity unanswered (`answered` stays false), keeps whatever answer it had
 *    before (T74: one dead request must never blank a season) and is **retried by itself**, with a
 *    backoff that caps, and with a per-read budget so a read that hangs is abandoned instead of
 *    waiting forever.
 */

/** How long one playback read may take before it is abandoned and asked again. */
export const PLAYBACK_READ_TIMEOUT_MS = 4000;

/** The pause before the first retry of the identities that failed. Doubles every round. */
export const PLAYBACK_RETRY_MS = 400;

/**
 * The ceiling of that pause: a season whose reads keep failing is asked once per ceiling.
 *
 * This ceiling is the only brake, and it is deliberate (T84 §2): the loop has **no round limit**.
 * The reviewed bundle stopped after 8 rounds (~82 s), so a block of `/playback` longer than that
 * left the rows neutral until a mutation or a navigation — the screen had given up without saying
 * so, and the viewer could not make it ask again. A read is now attempted for as long as the row is
 * on screen (the effect's cleanup is the only stop), and the cap keeps a long outage civil at one
 * round per 30 s instead of a request every 400 ms.
 */
export const PLAYBACK_RETRY_MAX_MS = 30_000;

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
  /** The last failed season read, kept visible until one succeeds — the old `series` is stale. */
  error: ApiError | null;
  /**
   * `true` when every identity of the season holds an answer read for **that** identity. A read that
   * failed does not count: the season is still unanswered, and the hook keeps asking.
   */
  answered: boolean;
  reload: () => void;
  /** The same read, answered: resolves with the fresh season once it lands (T67). */
  refresh: () => Promise<TvSeriesDetail | null>;
  /** The answer that applies to this episode **right now** — identity included. */
  playbackOf: (episode: Pick<TvEpisode, 'id' | 'hasFile' | 'download'>) => PlaybackDTO | null;
  /** Forget one episode's answer (a mutation changed it) and read that one again. */
  invalidate: (episodeId: number | null) => void;
  /**
   * Spec 58: re-verify playback for one file. Reads `/playback` first (the api probes the file and
   * persists the verdict), then re-reads the season so `EpisodeDTO.playback` carries the fresh
   * verdict, and stores the answer under the new identity (state/verdict included in the key).
   */
  reverify: (episodeId: number | null) => Promise<void>;
}

/**
 * One read of one episode, with its own budget.
 *
 * A read that never settles is answered `null` when the budget runs out, which puts the identity
 * back in the queue for the next round instead of blocking the season forever — the "stuck for
 * good" half of T83 §1. The abort is sent too, so a real request stops; the race is what makes the
 * budget hold even when the transport ignores the signal.
 */
const readPlayback = async (
  episodeId: number,
  key: string,
  timeoutMs: number,
): Promise<PlaybackAnswer> => {
  const controller = new AbortController();
  const abort = window.setTimeout(() => controller.abort(), timeoutMs);
  const expired = new Promise<null>((resolve) => {
    window.setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return {
      episodeId,
      key,
      playback: await Promise.race([
        fetchEpisodePlayback(episodeId, { signal: controller.signal }),
        expired,
      ]),
    };
  } catch {
    // A failed read is not an answer: `null` keeps whatever the row already knew (T74).
    return { episodeId, key, playback: null };
  } finally {
    window.clearTimeout(abort);
  }
};

export function useEpisodeData(
  seriesId: number,
  /**
   * The timings, as parameters: a suite states them instead of waiting four seconds for a budget it
   * is not testing. The screen passes none and gets the defaults.
   */
  options: { readTimeoutMs?: number; retryMs?: number; maxRetryMs?: number } = {},
): EpisodeData {
  const readTimeoutMs = options.readTimeoutMs ?? PLAYBACK_READ_TIMEOUT_MS;
  const retryMs = options.retryMs ?? PLAYBACK_RETRY_MS;
  const maxRetryMs = options.maxRetryMs ?? PLAYBACK_RETRY_MAX_MS;

  /*
   * The season read has no polling: `useApi` keeps the last `data` on screen (no flicker) but keeps
   * its failure in `error` until a read succeeds, so `reload`/`refresh` are an explicit, observable
   * retry. The retry loop below belongs to `/playback` only and is never used for the season.
   */
  const detail = useApi((signal) => fetchTvSeries(seriesId, { signal }), [seriesId]);
  const { refresh: refreshSeason } = detail;
  const series = detail.data;

  const episodes = useMemo<TvEpisode[]>(() => sortedEpisodes(series?.episodes ?? []), [series]);
  const identities = useMemo(() => playbackIdentities(episodes), [episodes]);
  const signature = useMemo(() => identitySignature(identities), [identities]);

  const [playbacks, setPlaybacks] = useState<Readonly<Record<number, PlaybackEntry>>>({});
  /** Bumped by `invalidate` and by a retry: the read effect looks at the entries again. */
  const [generation, setGeneration] = useState(0);

  const playbacksRef = useRef(playbacks);
  playbacksRef.current = playbacks;
  const identitiesRef = useRef(identities);
  identitiesRef.current = identities;
  /** Consecutive rounds that came back with at least one failure — the backoff's exponent. */
  const failedRounds = useRef(0);
  /** The retry in flight; one at a time, replaced by the next round. */
  const retryTimer = useRef<number | null>(null);

  useEffect(() => {
    if (signature === '') return;
    /*
     * Only the identities without a usable answer are asked. On the first pass that is the whole
     * season; after `invalidate(id)` it is exactly one episode; after a failed read it is the
     * identities that failed, and nothing else.
     */
    const missing = [...identitiesRef.current].filter(
      ([episodeId, key]) => playbacksRef.current[episodeId]?.key !== key,
    );
    if (missing.length === 0) {
      failedRounds.current = 0;
      return;
    }

    let active = true;
    void Promise.all(
      missing.map(([episodeId, key]) => readPlayback(episodeId, key, readTimeoutMs)),
    ).then((answers) => {
      if (!active) return;
      setPlaybacks((current) => mergePlaybackAnswers(current, answers, identitiesRef.current));

      const failed = answers.some((answer) => answer.playback === null);
      if (!failed) {
        failedRounds.current = 0;
        return;
      }
      // A read that failed is not an answer: the season stays unanswered and the identity is asked
      // again — without a reload, without dropping the answers that did land, and **without a round
      // limit** (T84 §2). The pause grows only up to `PLAYBACK_RETRY_MAX_MS`, and the cleanup below
      // is what ends the loop when the row leaves the screen.
      failedRounds.current += 1;
      const backoff = retryMs * 2 ** Math.min(failedRounds.current - 1, 16);
      const delay = Math.min(maxRetryMs, backoff);
      retryTimer.current = window.setTimeout(() => setGeneration((value) => value + 1), delay);
    });

    return () => {
      active = false;
      if (retryTimer.current !== null) {
        window.clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };
  }, [generation, maxRetryMs, readTimeoutMs, retryMs, signature]);

  /**
   * The season is answered when every identity holds an answer read for that identity — the one
   * definition that cannot be satisfied by a `null`.
   */
  const answered = useMemo(() => {
    for (const [episodeId, key] of identities) {
      if (playbacks[episodeId]?.key !== key) return false;
    }
    return true;
  }, [identities, playbacks]);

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
    // A mutation is a fresh start: the backoff of an old failure must not delay this read.
    failedRounds.current = 0;
    setGeneration((current) => current + 1);
  }, []);

  /**
   * Spec 58 retry: first the fresh `/playback` read (which makes the api probe/persist the verdict),
   * then the season read, then the cache entry is keyed by the refreshed episode identity (which
   * includes playback state/reason). The UI moves to ready as soon as the verdict makes both halves
   * agree; a failed read leaves the row unanswered and schedules the normal retry.
   */
  const reverify = useCallback(
    async (episodeId: number | null): Promise<void> => {
      if (episodeId === null) return;
      const key = identitiesRef.current.get(episodeId);
      if (key === undefined) return;
      // Drop the stale answer before the probe so nothing from before the retry can paint.
      setPlaybacks((current) => {
        if (current[episodeId] === undefined) return current;
        const next = { ...current };
        delete next[episodeId];
        return next;
      });
      const answer = await readPlayback(episodeId, key, readTimeoutMs);
      const fresh = await refreshSeason();
      const freshEpisode =
        fresh === null ? undefined : fresh.episodes.find((episode) => episode.id === episodeId);
      const nextKey = freshEpisode === undefined ? null : episodePlaybackKey(freshEpisode);
      failedRounds.current = 0;
      setPlaybacks((current) => {
        const next = { ...current };
        if (next[episodeId]?.key !== nextKey) delete next[episodeId];
        if (answer.playback !== null && nextKey !== null) {
          next[episodeId] = { key: nextKey, playback: answer.playback };
        }
        return next;
      });
      if (answer.playback === null) setGeneration((current) => current + 1);
    },
    [readTimeoutMs, refreshSeason],
  );

  return {
    series,
    episodes,
    playbacks,
    identities,
    loading: detail.loading,
    error: detail.error,
    answered,
    reload: detail.reload,
    refresh: detail.refresh,
    playbackOf,
    invalidate,
    reverify,
  };
}
