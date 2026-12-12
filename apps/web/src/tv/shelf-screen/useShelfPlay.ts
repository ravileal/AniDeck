import { useCallback, useEffect, useRef, useState } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { toApiError } from '../../api/client';
import { getPlayback } from '../../api/playback';
import type { PlaybackDTO } from '../../api/types';
import { playbackTarget } from '../../player/playbackTarget';
import { PREPARING_PLAYER_COPY } from '../episode/episode-card/service/copy';
import {
  WATCH_POLL_TIMEOUT_MS,
  WATCH_STALL_MESSAGE,
  watchStartNotice,
} from '../focus/series/watch';
import { playerLabel } from '../seriesNavigation';
import { tvPlayState } from '../tvPlayState';
import { watchEpisode } from '../tvSeriesApi';
import type { TvHomeCard } from './types';

/**
 * The shelf's «assistir enquanto baixa» (S49): an episode press that cannot play yet queues the
 * episode through `watch` — the series screen's own chain — paints the wait, and opens the
 * player on the playback that finally mounts.
 *
 * Two beats, mirroring OK on the series screen:
 * 1. playable right now (the fast read) opens the player on the spot, no queue write;
 * 2. otherwise `POST …/watch` guarantees the queue row; its answer may already be playable,
 *    else playback is re-read until the torrent mounts or the shared watch budget runs out.
 *    A failure paints its own sentence (the shared watch notice) and navigates nowhere.
 *
 * `false` from `playEpisode` is only for a card that names no series/season/number to queue
 * by — the caller keeps its series meaning for those.
 */
export interface ShelfPlayPendingView {
  message: string;
  error: boolean;
}

export interface ShelfPlay {
  pendingPlay: ShelfPlayPendingView | null;
  playEpisode: (card: TvHomeCard, episodeId: number) => Promise<boolean>;
}

/** How often playback is re-read while a queued episode mounts. */
const PLAY_POLL_MS = 2_000;

/** How long a watch failure stays on screen before the shelf takes it back. */
const PLAY_ERROR_MS = 6_000;

function openPlayerOn(
  navigate: NavigateFunction,
  card: TvHomeCard,
  episodeId: number,
  playback: PlaybackDTO,
): void {
  navigate('/tv/play', {
    state: tvPlayState({
      playback,
      title: playerLabel(card.season ?? 0, card.number ?? 0, card.title),
      seriesId: card.seriesId,
      episodeId,
      // The play was born on the home: Voltar returns here, not to the series page
      // (run anime-tracker-ui-v6, defeito 10). The card is already remembered by the caller,
      // so the ring lands back on it.
      returnTo: '/tv',
    }),
  });
}

/** The fast read: the playback when the player can open it right now, else `null`. */
async function readPlayable(episodeId: number): Promise<PlaybackDTO | null> {
  const playback = await getPlayback('episode', episodeId).catch(() => null);
  return playback !== null && playbackTarget(playback) !== null ? playback : null;
}

/** The shared watch failure as one sentence (title, plus its description when it adds one). */
function watchFailureMessage(reason: unknown): string {
  const error = toApiError(reason);
  const notice = watchStartNotice(error.status, error.code, error.message);
  return notice.description !== '' && notice.description !== notice.title
    ? `${notice.title} — ${notice.description}`
    : notice.title;
}

/** Re-read playback until it mounts or the shared watch budget runs out. */
async function pollForPlayable(
  episodeId: number,
  alive: () => boolean,
): Promise<PlaybackDTO | null> {
  const deadline = Date.now() + WATCH_POLL_TIMEOUT_MS;
  while (alive() && Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, PLAY_POLL_MS);
    });
    const playback = await readPlayable(episodeId);
    if (playback !== null) return playback;
  }
  return null;
}

interface PlayEpisodeDeps {
  navigate: NavigateFunction;
  token: number;
  isAlive: (token: number) => boolean;
  setPending: (pending: ShelfPlayPendingView | null) => void;
  fail: (message: string) => void;
}

async function playEpisodeCard(
  card: TvHomeCard,
  episodeId: number,
  deps: PlayEpisodeDeps,
): Promise<boolean> {
  const alive = (): boolean => deps.isAlive(deps.token);
  const playableNow = await readPlayable(episodeId);
  if (playableNow !== null) {
    if (alive()) openPlayerOn(deps.navigate, card, episodeId, playableNow);
    return true;
  }

  const { seriesId, season, number } = card;
  if (!alive()) return true;
  if (seriesId == null || season == null || number == null) return false;

  deps.setPending({ message: PREPARING_PLAYER_COPY, error: false });
  try {
    const answer = await watchEpisode(seriesId, season, number);
    if (!alive()) return true;
    if (answer.playback !== null && playbackTarget(answer.playback) !== null) {
      deps.setPending(null);
      openPlayerOn(deps.navigate, card, episodeId, answer.playback);
      return true;
    }
  } catch (reason) {
    if (alive()) deps.fail(watchFailureMessage(reason));
    return true;
  }

  const mounted = await pollForPlayable(episodeId, alive);
  if (mounted !== null && alive()) {
    deps.setPending(null);
    openPlayerOn(deps.navigate, card, episodeId, mounted);
    return true;
  }
  if (alive()) deps.fail(WATCH_STALL_MESSAGE);
  return true;
}

export function useShelfPlay(navigate: NavigateFunction): ShelfPlay {
  const [pendingPlay, setPendingPlay] = useState<ShelfPlayPendingView | null>(null);
  /** The in-flight watch-and-wait, as a token: a newer press (or unmount) replaces it. */
  const playToken = useRef(0);
  const errorTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      playToken.current += 1;
      if (errorTimer.current !== null) window.clearTimeout(errorTimer.current);
    },
    [],
  );

  const fail = useCallback((message: string): void => {
    setPendingPlay({ message, error: true });
    if (errorTimer.current !== null) window.clearTimeout(errorTimer.current);
    errorTimer.current = window.setTimeout(() => setPendingPlay(null), PLAY_ERROR_MS);
  }, []);

  const playEpisode = useCallback(
    (card: TvHomeCard, episodeId: number): Promise<boolean> => {
      const token = playToken.current + 1;
      playToken.current = token;
      return playEpisodeCard(card, episodeId, {
        navigate,
        token,
        isAlive: (candidate) => playToken.current === candidate,
        setPending: setPendingPlay,
        fail,
      });
    },
    [fail, navigate],
  );

  return { pendingPlay, playEpisode };
}
