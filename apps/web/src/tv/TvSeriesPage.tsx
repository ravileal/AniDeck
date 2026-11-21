import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import { canCancel } from '../api/queue';
import { openQueueStream } from '../api/queueStream';
import { confirmEpisodeRemoval, awaitEpisodeAction } from '../api/series';
import type { EpisodeRemovalBlocker } from '../api/series';
import { playbackTarget } from '../player/playbackTarget';
import {
  formatLabel,
  followSubfocus,
  subfocusVerbs,
  airingLabel,
  episodeKey,
  EPISODE_ACTION_LEGEND,
  genreChips,
  initialEpisodeIndex,
  isPlayablePlayback,
  nextEpisodeLabel,
  playerLabel,
  TV_SERIES_LIST_SELECTOR,
  focusScrollDelta,
  scoreBadge,
  seriesMetaLine,
  seriesSynopsis,
  situationFlags,
  situationOf,
  watchFailureReason,
  watchPollVerdict,
  watchStartNotice,
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_TIMEOUT_MESSAGE,
  SERIES_SITUATIONS,
} from './seriesNavigation';
import type { EpisodeOrb, EpisodeVerb, SeriesSituation } from './seriesNavigation';
import { useTvFocus } from './useTvFocus';
import type { TvFocus, TvStopMap } from './useTvFocus';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';
import { tvPlayState } from './tvPlayState';
import { DELETE_ARM_MS, REMOVAL_MS, UndoToast, useUndoWindow } from '../components/undo';
import type { UndoNotice } from '../components/undo';
import {
  cancelDownload,
  deleteEpisodeFile,
  fetchDownloadSnapshot,
  fetchEpisodePlayback,
  patchTracking,
  removeTvSeries,
  watchEpisode,
} from './tvSeriesApi';
import type { TvDownloadSnapshot, TrackingFlags } from './tvSeriesApi';
import { downloadSnapshotFromQueue } from './watchReadiness';
import { EpisodeCard } from './episode/EpisodeCard';
import { allows } from './episode/actions';
import { episodeRow } from './episode/row';
import type { EpisodeControl, TvEpisodeRow } from './episode/row';
import { useDownloadPercents } from './episode/useDownloadPercents';
import { useEpisodeData } from './episode/useEpisodeData';
import './tvSeries.css';

/**
 * `/tv/series/:id` — one series on the television, laid out like a media server (T37 F5, S4).
 *
 * This file is the screen: the left column (facts, situation chips, the series' own removal) and the
 * season list, which is a `useTvFocus` ring. Everything a row *decides* lives in
 * `apps/web/src/tv/episode/` — the union (`state.ts`), the action table (`actions.ts`), the data
 * (`useEpisodeData.ts`) and the card (`EpisodeCard.tsx`) — and this screen only orchestrates the
 * writes, the undo window and the remote. `docs/plans/episode-item-refactor.md` has the measured
 * history; the four rules that survive it are:
 *
 * 1. **The list opens where the viewer stopped** (`initialEpisodeIndex`, from the api's `progress`).
 * 2. **`watched` is the api's word.** The screen only re-reads the season when it comes back into
 *    view (`pageshow`), which is how the number is fresh after a whole-page trip to the player.
 * 3. **An episode with nothing to play still opens the player** — `POST …/watch`, a spinner on the
 *    row, and a wait driven by the queue's own SSE with a 2 min budget while the torrent finds peers.
 * 4. **The player is a route of this app** (`/tv/play`), never a modal: remote keys do not cross an
 *    iframe.
 *
 * The removal (T44/T54/T64/T67/T70/T74) is the screen's one long-running state: the DELETE, the
 * proof (`confirmEpisodeRemoval`), the read that paints the answer (`awaitEpisodeAction`) and the
 * undo window all wear the same key, so the card never leaves its place, the trash keeps the ring,
 * and `Baixar` comes back in the very commit that ends the window.
 */

/** How the last "assistir enquanto baixa" went, for the item that asked. */
interface PendingState {
  key: string;
  phase: 'queuing' | 'waiting' | 'error';
  message: string;
  /**
   * The sentence under `message` (T53): the reason the shared failure table carries, so a 409 that
   * names a blocklist reason or a busy queue prints *that* instead of one blanket sentence.
   */
  detail?: string | null;
}

/** One chip of the left column: a situation for the tracker. */
export interface TvChip {
  key: string;
  label: string;
  active: boolean;
  description: string;
}

/**
 * The chips, in ring order: the three situations.
 *
 * There is no subtitle chip: the player derives the track from the file itself (a pt-BR track is
 * played and nothing is translated over it; a file without one gets the automatic rendition while
 * it downloads), so there is no preference left for the viewer to toggle here.
 */
export function seriesChips(tracking: { monitored: boolean; autoDownload: boolean }): TvChip[] {
  const active = situationOf(tracking);
  return SERIES_SITUATIONS.map((chip) => ({
    key: `situation:${chip.id}`,
    label: chip.label,
    active: chip.id === active,
    description: chip.description,
  }));
}

/**
 * The circle on a still (S2, pedido 5) — what replaced `assistido`, `faltam 12 min` and
 * `não iniciado` on the screen.
 *
 * Four faces and one ring: a check (watched, ring full), the minutes watched (in progress, ring at
 * the watched share), the total minutes (never started, ring empty) and a stopwatch (not aired yet,
 * ring empty). Everything a viewer needs in a word goes to `title` and to the still's `aria-label`;
 * what stays in the room is a shape that can be read from the sofa.
 *
 * T64 adds the fifth face on top of the same control: while the episode is downloading, the circle
 * keeps the play glyph and its ring becomes the **download share** (`downloadPercent`, pushed by the
 * queue stream). The still still opens the player — watching while it downloads is the point — and
 * the number is spoken, never printed as a second line on the row.
 *
 * The fill is a CSS custom property (`--tv-ring`) and the stylesheet turns it into a
 * `conic-gradient`, so the number is the only thing React knows and the arc is the paint's business.
 */
function EpisodeOrbView({
  orb,
  downloadPercent = null,
}: {
  orb: EpisodeOrb;
  downloadPercent?: number | null;
}): ReactElement {
  const downloading = downloadPercent !== null;
  const percent = downloading ? downloadPercent : orb.percent;
  const label = downloading ? `Assistir enquanto baixa · ${downloadPercent}%` : orb.label;
  return (
    <span
      className="tv-series-orb"
      data-tv-orb={downloading ? 'download' : orb.variant}
      data-ring-percent={String(percent)}
      data-partial={orb.partial ? 'true' : 'false'}
      style={{ ['--tv-ring']: String(percent) } as CSSProperties}
      title={label}
      aria-label={downloading ? label : undefined}
      aria-hidden={downloading ? undefined : 'true'}
    >
      <span className="tv-series-orb-ring" />
      <span className="tv-series-orb-face">
        {orb.variant === 'watched' ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M5 12.5 10 17.5 19 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : orb.variant === 'soon' ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="13" r="7.4" fill="none" stroke="currentColor" strokeWidth="2.2" />
            <path
              d="M10 2.6h4M12 9.6v3.8l2.4 1.7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
        ) : orb.minutes === null ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 6.5 18 12 9 17.5Z" fill="currentColor" />
          </svg>
        ) : (
          <>
            <span className="tv-series-orb-minutes">{orb.partial ? '<1' : orb.minutes}</span>
            <span className="tv-series-orb-unit">m</span>
          </>
        )}
      </span>
    </span>
  );
}

/**
 * The stops of the screen (T46 §1), in the screen's own order — never the DOM's.
 *
 * Four rows, not three: the removal stop is *below* the buttons of the first line, not the last
 * item of the chips row. That distinction is the fix the viewer asked for: `←` from the season can
 * only land on the first line (`back`/chips), `↓` on that line is the way to "Remover da
 * biblioteca", and `↑` from removal can only climb back to the first line — never into the `Excluir`
 * action a still carries on its right.
 */
const BACK_ROW = 0;
const CHIP_ROW = 1;
const REMOVE_ROW = 2;
const EPISODE_ROW = 3;
export const TV_SERIES_STOP_ROWS = Object.freeze({
  back: BACK_ROW,
  chips: CHIP_ROW,
  remove: REMOVE_ROW,
  episodes: EPISODE_ROW,
});

/**
 * How long a removal takes to leave (T46 §6, shared with the toast since T54). The DELETE runs in
 * parallel; the route change waits for the animation so the viewer sees the item leave instead of the
 * screen blinking away.
 */
export const REMOVAL_ANIMATION_MS = REMOVAL_MS;

/** The armed window is the shared one (T64): `DELETE_ARM_MS` in `components/undo`. */
export { DELETE_ARM_MS };

/**
 * The explicit map the ring walks (T46 §1). It is exported so the keyboard tests can read the same
 * statement the screen uses instead of inferring it from the rendered order.
 */
export function tvSeriesStopMap(chipCount: number, episodeCount: number): TvStopMap {
  return [
    // Back: ↓ hands over to the chips; ↑ has nowhere to go (it is the top of the screen).
    { axis: 'horizontal', count: 1, down: CHIP_ROW },
    // The first line: ←/→ walk back and the chips, ↑ returns to the back arrow, ↓ is removal.
    {
      axis: 'horizontal',
      count: Math.max(0, chipCount),
      up: BACK_ROW,
      down: REMOVE_ROW,
      right: EPISODE_ROW,
    },
    // Removal: a row of its own. ↑ is the first line; ↓ enters the season.
    { axis: 'horizontal', count: 1, up: CHIP_ROW, down: EPISODE_ROW },
    // The season: ↑/↓ walk it, ← is the first line. → is the row's own action, intercepted by the
    // screen before the ring (Baixar / Cancelar / Excluir).
    { axis: 'vertical', count: Math.max(0, episodeCount), left: CHIP_ROW },
  ];
}

/**
 * Why a removal did not finish, in the viewer's words (T64, T67).
 *
 * One sentence per reason the api can give, because a blanket "não foi possível" hides the only
 * thing that differs between them: a file the server still reports, a progress row left behind, a
 * player that still serves the deleted episode, or a read that never came back.
 */
const removalNotice = (reason: EpisodeRemovalBlocker): string => {
  switch (reason) {
    case 'file_still_there':
      return 'A remoção não terminou: o servidor ainda reporta o arquivo deste episódio.';
    case 'progress_still_there':
      return 'A remoção não terminou: o progresso deste episódio ainda está gravado no servidor.';
    case 'player_still_plays':
      return 'A remoção não terminou: o player ainda consegue abrir este episódio.';
    default:
      return 'Não foi possível confirmar a remoção: o servidor não respondeu.';
  }
};

export function TvSeriesPage(): ReactElement {
  const { id } = useParams<{ id: string }>();
  const seriesId = Number(id);
  const navigate = useNavigate();

  /**
   * The screen's one way out (S2, pedido 2): the round button, Escape and the webOS back key all land
   * on the shelf.
   *
   * `navigate('/tv')` and not `history.back()`: the library is a *route* of this app, and a viewer who
   * arrived from a deep link (or from the player) has no history entry that leads there.
   */
  const leaveToLibrary = useCallback((): void => {
    navigate('/tv');
  }, [navigate]);

  /**
   * The season and every answer: one hook, one truth (onda 3). `episodes` is already in display
   * order; `playbackOf` refuses an answer whose identity the episode has left (the end of the
   * `playable` ghost).
   */
  const data = useEpisodeData(seriesId);
  const { series, episodes, reload, refresh: refreshDetail, playbackOf, invalidate } = data;
  const backendReady = data.answered;

  /** The season of the render that started a wait: a callback runs after the rows may have changed. */
  const episodesRef = useRef(episodes);
  episodesRef.current = episodes;

  /**
   * Progress is the api's arithmetic; the screen only re-reads it. A whole-page trip to the player
   * and back is a fresh document, and `pageshow` is the moment the browser says the page is live
   * again — that is when the episode the viewer just watched needs its new position.
   */
  useEffect(() => {
    let seen = false;
    const refresh = (): void => {
      if (!seen) {
        seen = true;
        return;
      }
      reload();
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  /* --- the situation chips -------------------------------------------------- */

  const [tracking, setTracking] = useState<TrackingFlags | null>(null);
  const trackingRef = useRef<TrackingFlags | null>(null);
  const liveTracking: TrackingFlags =
    tracking ??
    (series === null
      ? { monitored: false, autoDownload: false }
      : { monitored: series.monitored, autoDownload: series.autoDownload });
  trackingRef.current = liveTracking;

  const [notice, setNotice] = useState<string | null>(null);
  /** What the screen just did (a cancelled download), in the accent tone — not an error. */
  const [flash, setFlash] = useState<string | null>(null);

  const applySituation = useCallback(
    (situation: SeriesSituation): void => {
      const previous = trackingRef.current;
      const flags = situationFlags(situation);
      if (
        previous !== null &&
        previous.monitored === flags.monitored &&
        previous.autoDownload === flags.autoDownload
      ) {
        return;
      }
      // Optimistic: the chip changes under the viewer's finger, and goes back if the api refuses.
      setTracking(flags);
      setNotice(null);
      void patchTracking(seriesId, flags).then(
        (answer) => setTracking(answer),
        (reason: unknown) => {
          if (previous !== null) setTracking(previous);
          setNotice(`Não foi possível mudar a situação: ${toApiError(reason).message}`);
        },
      );
    },
    [seriesId],
  );

  /* --- the removal the screen owns (T70) ------------------------------------ */

  /**
   * The row whose trash is **armed** (T64): the first OK asked for the removal on the button itself,
   * and the second one inside {@link DELETE_ARM_MS} does it. `null` is the plain trash.
   */
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  /**
   * The row whose file is being deleted right now (T64): the write, the proof and the read that
   * paints the answer. The still stays exactly where it is, and, until the api confirms **and this
   * screen has read the answer it paints**, the row answers no play, download or cancel (T67).
   */
  const [removingDelete, setRemovingDelete] = useState<string | null>(null);
  /** The armed window's one timer; a second arm replaces it instead of stacking. */
  const armTimer = useRef<number | null>(null);

  /** The row that just lost its file, kept for the undo: `Desfazer` is a download. */
  const removed = useRef<TvEpisodeRow | null>(null);

  /**
   * The undo window (T54/T70): open *after* the DELETE, closed by `Desfazer` or by the 5 s running
   * out. The window no longer hides the row — it keeps its place and its removal ring, and the undo
   * is an affordance on the card itself, next to the toast.
   */
  const undo = useUndoWindow({
    onUndo: async (undoNotice: UndoNotice): Promise<void> => {
      const row =
        removed.current !== null && removed.current.key === undoNotice.key ? removed.current : null;
      if (row === null) throw new Error('este episódio não está mais na temporada');
      try {
        await watchEpisode(seriesId, row.season, row.number);
      } catch (reason: unknown) {
        throw new Error(toApiError(reason).message);
      }
      if (!alive.current) return;
      removed.current = null;
      invalidate(row.episodeId);
      // The queued download is painted before the removal ends, so `Baixar` never comes back
      // enabled over an episode that is already downloading (T70).
      await refreshDetail();
      if (!alive.current) return;
      setFlash(`Baixando ${row.code} de novo`);
    },
    onExpire: (undoNotice: UndoNotice): void => {
      if (removed.current?.key === undoNotice.key) removed.current = null;
      if (!alive.current) return;
      // No undo: the file is gone and the api is the one that says so. The row comes back as
      // "pronto para baixar", not as the downloaded copy the viewer just deleted.
      reload();
    },
  });

  /**
   * T70: **one** removal, one key, no gaps — from the press to the moment the episode is
   * downloadable again. The write owns the first half, the undo window the second, and they are
   * joined here so the screen can never hold two disagreeing flags.
   */
  const undoKey = undo.notice?.key ?? null;
  const removalKey = removingDelete ?? undoKey;
  const removingRef = useRef<string | null>(null);
  removingRef.current = removalKey;
  const undoKeyRef = useRef<string | null>(null);
  undoKeyRef.current = undoKey;

  /**
   * The rows: one call to `episodeRow` per episode, which is one call to `deriveEpisodeCardState`.
   * The removal and the queue's own percent are the only two things the screen adds, and both are
   * inputs of the union, never a decision of its own.
   */
  const anyDownloading = useMemo(
    () =>
      episodes.some(
        (episode) =>
          episode.download !== null &&
          episode.download !== undefined &&
          canCancel(episode.download.state),
      ),
    [episodes],
  );
  const percents = useDownloadPercents(seriesId, episodes, anyDownloading);

  const rows = useMemo<TvEpisodeRow[]>(() => {
    // One clock for the whole list: two rows must not disagree about "now" by a millisecond, and
    // `airDate > now` is what decides `Em breve` (S2, pedido 4).
    const now = Date.now();
    return episodes.map((episode) =>
      episodeRow(episode, playbackOf(episode), now, {
        removal:
          removalKey === episodeKey(episode)
            ? {
                active: true,
                undoOpen: undoKey === episodeKey(episode),
                busy: removingDelete === episodeKey(episode),
              }
            : null,
        downloadPercent: percents.get(episodeKey(episode)) ?? null,
      }),
    );
  }, [episodes, percents, playbackOf, removalKey, removingDelete, undoKey]);

  const chips = useMemo<TvChip[]>(() => seriesChips(liveTracking), [liveTracking]);

  /* --- playing -------------------------------------------------------------- */

  const [pending, setPending] = useState<PendingState | null>(null);
  const alive = useRef(true);
  /** The wait in flight: the episode, and when it started (the budget's origin). */
  const watching = useRef<{ row: TvEpisodeRow; startedAt: number } | null>(null);
  /** The 2 min budget: one timer, and it never fetches. */
  const budgetTimer = useRef<number | null>(null);
  /** The fallback poll's single timer — armed only while the stream is not live. */
  const fallbackTimer = useRef<number | null>(null);
  /** `openQueueStream`'s idempotent close; `null` while nothing is being watched. */
  const closeStream = useRef<(() => void) | null>(null);
  /** Whether the relay's last word was `hub: live`; the fallback's only switch. */
  const streamLive = useRef(false);

  /**
   * Ends the wait: the subscription, both timers and the pending row. Idempotent on purpose —
   * `openPlayer`, both terminal verdicts and unmount all call it.
   */
  const stopPolling = useCallback((): void => {
    if (budgetTimer.current !== null) {
      window.clearTimeout(budgetTimer.current);
      budgetTimer.current = null;
    }
    if (fallbackTimer.current !== null) {
      window.clearTimeout(fallbackTimer.current);
      fallbackTimer.current = null;
    }
    const close = closeStream.current;
    closeStream.current = null;
    streamLive.current = false;
    watching.current = null;
    if (close !== null) close();
  }, []);
  /**
   * The screen is alive while it is mounted. The flag is set on **every** mount, not only on the
   * first: React (StrictMode, and any re-mount of the same document) runs the cleanup once without
   * unmounting the screen for good, and a flag left `false` by that pass quietly turned every async
   * continuation of this screen into a no-op.
   */
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  /**
   * Opens the player — **in this app**, on its own route (T38). The stop is written first, because
   * the series screen is re-entered (and re-reads the season) when the player closes. Only a
   * playback whose target is mountable leaves the screen.
   */
  const openPlayer = useCallback(
    (row: TvEpisodeRow): void => {
      const answer = row.answer;
      if (answer === null || playbackTarget(answer) === null) return;
      stopPolling();
      setPending(null);
      tvFocusMemory.remember(tvSeriesFocus(seriesId), row.key);
      navigate('/tv/play', {
        state: tvPlayState({
          playback: answer,
          title: playerLabel(row.season, row.number, series?.titleRomaji ?? null),
          seriesId: Number.isSafeInteger(seriesId) && seriesId > 0 ? seriesId : null,
          episodeId: row.episodeId,
          // No subtitle preference travels: the player derives the track from the file, and the
          // answer's own `playback.subtitle` is the verdict the screen already shows (T40 §7).
        }),
      });
    },
    [navigate, series?.titleRomaji, seriesId, stopPolling],
  );

  /**
   * Waits for one episode, driven by the queue stream instead of a 4 s poll (T38.1).
   *
   * Three things arrive, and only one of them is a request: one initial `GET …/download` (a row that
   * is already terminal must not spin until the socket is up), the pushes (translated by
   * `downloadSnapshotFromQueue` and handed to `watchPollVerdict`), and the budget (one `setTimeout`
   * that does not fetch). While the relay reports the hub as not live the screen falls back to
   * `fetchDownloadSnapshot` on `WATCH_FALLBACK_POLL_MS` — slow, so it is a safety net.
   */
  const beginWatch = useCallback(
    (row: TvEpisodeRow): void => {
      if (row.episodeId === null) return;
      const episodeId: number = row.episodeId;
      const startedAt = Date.now();
      watching.current = { row, startedAt };

      const stillWatching = (): boolean => alive.current && watching.current !== null;

      function fail(message: string): void {
        stopPolling();
        setPending({ key: row.key, phase: 'error', message });
      }

      function armFallback(): void {
        if (fallbackTimer.current !== null) return;
        fallbackTimer.current = window.setTimeout(() => {
          fallbackTimer.current = null;
          void pollSnapshot();
        }, WATCH_FALLBACK_POLL_MS);
      }

      async function pollSnapshot(): Promise<void> {
        const snapshot = await fetchDownloadSnapshot(seriesId, row.season, row.number).catch(
          () => null,
        );
        await settle(snapshot);
      }

      async function settle(snapshot: TvDownloadSnapshot | null): Promise<void> {
        if (!stillWatching()) return;
        const verdict = watchPollVerdict(snapshot, Date.now() - startedAt);
        if (verdict === 'failed') {
          fail(watchFailureReason(snapshot));
          return;
        }
        if (verdict === 'wait') {
          // `wait` issues nothing here: a push has already said everything there is to say.
          if (!streamLive.current) armFallback();
          return;
        }

        // The wait ends on a **fresh** read of `/playback`: the answer held before the download
        // started is the one that said there was nothing to open.
        const playback = await fetchEpisodePlayback(episodeId);
        if (!stillWatching()) return;
        if (playback !== null && playbackTarget(playback) !== null) {
          openPlayer({ ...row, answer: playback });
          return;
        }
        // The row is imported but `/playback` has nothing to mount yet. The queue has no further
        // frame to send about it, so the fallback watches that last step (and the budget ends it).
        armFallback();
      }

      budgetTimer.current = window.setTimeout(
        () => fail(WATCH_TIMEOUT_MESSAGE),
        WATCH_POLL_TIMEOUT_MS,
      );
      void pollSnapshot();

      closeStream.current = openQueueStream({
        onQueue: (snapshot) => {
          if (!stillWatching()) return;
          void settle(
            downloadSnapshotFromQueue(snapshot.items, {
              seriesId,
              season: row.season,
              episode: row.number,
            }),
          );
        },
        onState: (state) => {
          if (!stillWatching()) return;
          streamLive.current = state === 'live';
          if (streamLive.current) {
            if (fallbackTimer.current !== null) {
              window.clearTimeout(fallbackTimer.current);
              fallbackTimer.current = null;
            }
            return;
          }
          armFallback();
        },
        onConnection: (connection) => {
          // A closed link can deliver no frame at all until `EventSource` reconnects.
          if (!stillWatching() || connection !== 'closed') return;
          streamLive.current = false;
          armFallback();
        },
      });
    },
    [openPlayer, playbackOf, seriesId, stopPolling],
  );

  /**
   * "Assistir enquanto baixa": queue the episode and wait for the player to be able to open it. The
   * POST is the slow half, so the spinner starts before the request; a playable playback in the
   * answer opens the player immediately (the player's own "Aguardando dados" is the right overlay).
   */
  const startWatch = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      // T67: a removal owns the episode — an OK here is ignored, never a download of the file being
      // unlinked.
      if (removingRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Preparando o player…' });

      try {
        const answer = await watchEpisode(seriesId, row.season, row.number);
        if (!alive.current) return;
        if (isPlayablePlayback(answer.playback)) {
          openPlayer({ ...row, answer: answer.playback });
          return;
        }
        setPending({ key: row.key, phase: 'waiting', message: 'Preparando o player…' });
        beginWatch(row);
      } catch (reason: unknown) {
        if (!alive.current) return;
        const error = toApiError(reason);
        const notice = watchStartNotice(error.status, error.code, error.message);
        setPending({
          key: row.key,
          phase: 'error',
          message: notice.title,
          detail: notice.description,
        });
      }
    },
    [beginWatch, openPlayer, seriesId, stopPolling],
  );

  /* --- the ring ------------------------------------------------------------- */

  const remembered = useRef<string | null>(tvFocusMemory.recall(tvSeriesFocus(seriesId)));

  const initial = useMemo<TvFocus | null>(() => {
    if (rows.length === 0) return null;
    const rememberedKey = remembered.current;
    if (rememberedKey !== null) {
      const index = rows.findIndex((row) => row.key === rememberedKey);
      if (index >= 0) return { row: EPISODE_ROW, index };
    }
    // Where the viewer stopped: the last started episode, else the next one, else the first.
    return { row: EPISODE_ROW, index: initialEpisodeIndex(rows) };
  }, [rows]);

  /** The episode whose `Baixar` icon the ring is standing on, by row key (`null`: on the still). */
  const [inDownload, setInDownload] = useState<string | null>(null);
  /** The episode whose `Cancelar` action the ring entered, by row key (T40 §5). */
  const [inCancel, setInCancel] = useState<string | null>(null);
  /** The row whose cancellation is waiting for the viewer's confirmation (T40 §5). */
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  /** The episode whose `Excluir` action the ring entered, by row key (T44). */
  const [inDelete, setInDelete] = useState<string | null>(null);
  /** The removal write is in flight; a second press must not send another DELETE. */
  const [removingSeries, setRemovingSeries] = useState(false);

  /**
   * T81: the sub-focus follows the control, whatever the swap.
   *
   * The row says which verbs it really paints (see `subfocusVerbs`), the sub-focus is resolved
   * against exactly those, and the state follows the answer. `useLayoutEffect` so the commit that
   * swaps the control is already the commit that carries the sub-focus — the screen never paints a
   * focus on a button that does not exist, not even between commits.
   */
  useLayoutEffect(() => {
    const asked: EpisodeVerb | null =
      inDownload !== null
        ? 'download'
        : inCancel !== null
          ? 'cancel'
          : inDelete !== null
            ? 'delete'
            : null;
    if (asked === null) return;
    const key = inDownload ?? inCancel ?? inDelete;
    if (key === null) return;
    const row = rows.find((candidate) => candidate.key === key);
    const next = followSubfocus(asked, subfocusVerbs(row, removalKey === key));
    if (next === asked) return;
    // One answer, three flags: written together, so the screen can never hold two sub-focuses.
    setInDownload(next === 'download' ? key : null);
    setInCancel(next === 'cancel' ? key : null);
    setInDelete(next === 'delete' ? key : null);
    // The question belongs to the cancellation: a sub-focus that left it takes the question with it.
    if (next !== 'cancel') setConfirmCancel(null);
  }, [inCancel, inDelete, inDownload, removalKey, rows]);

  /**
   * `Baixar` (S2, pedido 6): queue the episode and **stay on the screen**.
   *
   * Same `POST …/watch` the OK key uses, minus the trip. T53: the answer is a queue row, so the
   * season is re-read before the spinner clears — the row then shows the download that really
   * exists instead of looking like nothing happened.
   */
  const downloadOnly = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      if (removingRef.current === row.key) return;
      // T68: the row is on its way out — the undo window takes no new write from it.
      if (undoKeyRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Baixando…' });
      try {
        await watchEpisode(seriesId, row.season, row.number);
        if (!alive.current) return;
        setPending(null);
        invalidate(row.episodeId);
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        const error = toApiError(reason);
        const notice = watchStartNotice(error.status, error.code, error.message);
        setPending({
          key: row.key,
          phase: 'error',
          message: notice.title,
          detail: notice.description,
        });
      }
    },
    [invalidate, reload, seriesId, stopPolling],
  );

  /**
   * `Cancelar` (T40 §5): the queue screen's action, from the sofa. Same route and same predicate
   * (`canCancel`) as the queue page, so the screen never offers a cancel the api would refuse — it
   * is destructive, which is why the action asks the viewer to confirm before it runs.
   */
  const cancelRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.cancelItemId === null) return;
      if (removingRef.current === row.key) return;
      if (undoKeyRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Cancelando…' });
      try {
        await cancelDownload(row.cancelItemId);
        if (!alive.current) return;
        setPending(null);
        // T81: the question is answered, so it is dropped — but the sub-focus is **not** cleared
        // here. `Cancelar` is still painted until the read lands, and when `Baixar` takes its place
        // the layout effect above moves the focus into the new control; clearing it here is exactly
        // what used to leave the returned `Baixar` unreachable from the remote.
        setConfirmCancel(null);
        setFlash('Download cancelado');
        invalidate(row.episodeId);
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          message: `não foi possível cancelar: ${toApiError(reason).message}`,
        });
      }
    },
    [invalidate, reload, stopPolling],
  );

  /** First press on `Cancelar`: nothing destructive happens, the row asks (T40 §5). */
  const askCancel = useCallback((row: TvEpisodeRow): void => {
    if (row.cancelItemId === null) return;
    if (removingRef.current === row.key) return;
    setInDownload(null);
    setInCancel(row.key);
    setConfirmCancel(row.key);
    setFlash(null);
  }, []);

  /** Drops the armed window: called on the timeout, on any other press, and on leaving the action. */
  const disarmDelete = useCallback((): void => {
    if (armTimer.current !== null) {
      window.clearTimeout(armTimer.current);
      armTimer.current = null;
    }
    setArmedDelete(null);
  }, []);

  /**
   * The first OK on a trash (T64): nothing is written, the button itself turns into the question.
   * The arming lives in the screen and not in the row, because the rule is "one armed control at a
   * time": a second OK anywhere else (or the same OK 3 s later) puts the plain trash back.
   */
  const armDelete = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingDelete !== null || row.episodeId === null || !row.hasFile) return;
      disarmDelete();
      setInDelete(row.key);
      setArmedDelete(row.key);
      setFlash(null);
      setNotice(null);
      armTimer.current = window.setTimeout(() => {
        armTimer.current = null;
        setArmedDelete((current) => (current === row.key ? null : current));
      }, DELETE_ARM_MS);
    },
    [disarmDelete, removingDelete],
  );

  useEffect(() => () => disarmDelete(), [disarmDelete]);

  /**
   * `Excluir` (T44, two stages since T64): the second OK deletes the file.
   *
   * The grammar, in order: the first OK asks on the control; the second deletes and the still does
   * not move; the card leaves only when the api says the removal is over (`confirmEpisodeRemoval`);
   * and — T67 — only when the screen's own read paints the answer (`awaitEpisodeAction`). T70: the
   * undo window then takes the removal over in the same commit, so the ring never blinks off and
   * `Baixar` comes back exactly when the window closes.
   */
  const deleteRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null || !row.hasFile) return;
      if (removingDelete !== null) return;
      if (armedDelete !== row.key) {
        armDelete(row);
        return;
      }

      const episodeId: number = row.episodeId;
      disarmDelete();
      setInDelete(row.key);
      setRemovingDelete(row.key);
      stopPolling();
      setFlash(null);
      setNotice(null);
      // A second removal while the first window is still open: the earlier row must not come back
      // as "downloaded" the moment its mark is replaced, so the season is read again first.
      if (undo.notice !== null) void reload();

      try {
        await deleteEpisodeFile(seriesId, row.season, row.number);
        if (!alive.current) return;

        const proof = await confirmEpisodeRemoval({
          seriesId,
          season: row.season,
          number: row.number,
          episodeId,
        });
        if (!alive.current) return;

        if (!proof.removed) {
          // Not over: the card goes back to what it was, with the reason. No undo, no leaving.
          setRemovingDelete(null);
          setNotice(removalNotice(proof.reason));
          return;
        }

        // The proof is the only thing that invalidates the answer the screen held: without this the
        // stale "playable" read before the DELETE kept opening the file it had just lost. One entry,
        // and only it (onda 3).
        invalidate(episodeId);

        // T67: the removal indicator ends on the read that makes the card usable, not on the write.
        const settlement = await awaitEpisodeAction(refreshDetail, {
          season: row.season,
          number: row.number,
          // The read's own episode, so the answer has to describe the file the api just reported.
          playbackFor: (episode) => playbackOf(episode),
        });
        if (!alive.current) return;

        if (settlement.action === null) {
          setRemovingDelete(null);
          setNotice(removalNotice(settlement.reason ?? 'unanswered'));
          return;
        }

        // The read landed: the card now paints the episode as re-grabbable. T70: the removal does
        // not end here — the undo window takes it over in this same commit.
        setRemovingDelete(null);
        removed.current = row;
        undo.open({
          key: row.key,
          label: `${row.code} · ${row.title}`,
          detail: 'o arquivo não volta do disco; desfazer baixa o episódio de novo',
        });
      } catch (reason: unknown) {
        if (!alive.current) return;
        // The write failed: nothing left, nothing to undo — put the row back and say why.
        setRemovingDelete(null);
        undo.close();
        removed.current = null;
        setPending({
          key: row.key,
          phase: 'error',
          message: `não foi possível excluir: ${toApiError(reason).message}`,
        });
      }
    },
    [
      armDelete,
      armedDelete,
      disarmDelete,
      invalidate,
      playbackOf,
      refreshDetail,
      reload,
      removingDelete,
      seriesId,
      stopPolling,
      undo,
    ],
  );

  /**
   * `Tentar de novo` on a file the player refused: the answer is the only thing that can change, so
   * the row forgets it and reads it again (onda 3's per-entry invalidation, in its smallest use).
   */
  const retryRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingRef.current === row.key) return;
      setPending(null);
      invalidate(row.episodeId);
    },
    [invalidate],
  );

  /**
   * `Remover da biblioteca` (T44, one press since T54), the series' own destructive verb.
   *
   * `deleteFiles=false` is spelled out: on a television the files staying on the server is the only
   * sensible outcome. After the `204` the route names a series that no longer exists, so the screen
   * leaves for the shelf instead of re-reading a 404.
   */
  const removeSeriesNow = useCallback(async (): Promise<void> => {
    if (removingSeries || !Number.isInteger(seriesId) || seriesId <= 0) return;
    setRemovingSeries(true);
    setFlash(null);
    setNotice(null);
    undo.close();
    try {
      await Promise.all([
        removeTvSeries(seriesId, { deleteFiles: false }),
        new Promise<void>((resolve) => window.setTimeout(resolve, REMOVAL_ANIMATION_MS)),
      ]);
      if (!alive.current) return;
      navigate('/tv');
    } catch (reason: unknown) {
      if (!alive.current) return;
      setRemovingSeries(false);
      setNotice(`Não foi possível remover a série: ${toApiError(reason).message}`);
    }
  }, [navigate, removingSeries, seriesId, undo]);

  /**
   * Escape and the webOS back key, with the row's own actions in front of them: a control the ring
   * stepped into is what "back" leaves, and only with nothing entered does the key mean the shelf.
   */
  const handleBack = useCallback((): void => {
    if (inDelete !== null) {
      disarmDelete();
      setInDelete(null);
      return;
    }
    if (inCancel !== null) {
      setInCancel(null);
      setConfirmCancel(null);
      return;
    }
    leaveToLibrary();
  }, [disarmDelete, inCancel, inDelete, leaveToLibrary]);

  /**
   * T70: the season's rows, all of them, always — the undo window no longer filters one out, so the
   * ring can stand on it and OK there is the undo.
   */
  const liveRows = rows;
  /** Where each live row sits in the ring: the stop index is its position among the rows. */
  const stopIndex = useMemo<ReadonlyMap<string, number>>(() => {
    const map = new Map<string, number>();
    liveRows.forEach((row) => map.set(row.key, map.size));
    return map;
  }, [liveRows]);

  const activate = useCallback(
    (
      focus: TvFocus,
      /**
       * `key` is the ring pressing OK on what it stands on; `pointer` is a click, which is a target
       * and never a sub-control (T40 §1).
       */
      source: 'key' | 'pointer' = 'key',
    ): void => {
      if (focus.row === BACK_ROW) {
        leaveToLibrary();
        return;
      }
      if (focus.row === REMOVE_ROW) {
        void removeSeriesNow();
        return;
      }
      if (focus.row === CHIP_ROW) {
        const chip = chips[focus.index];
        if (chip === undefined) return;
        const situation = chip.key.slice('situation:'.length) as SeriesSituation;
        applySituation(situation);
        return;
      }

      const row = liveRows[focus.index];
      if (row === undefined) return;
      // A removal owns the row (T64/T70): while it runs, the card answers exactly one thing, and it
      // is the undo. Before the window opens there is nothing to answer at all.
      if (row.key === removalKey) {
        if (row.key === undoKey) undo.undo();
        return;
      }
      // Belt and braces: the download icon's Enter never reaches the ring (the screen intercepts it
      // before), but if it ever did, the screen must download instead of opening the player.
      if (source === 'key' && inDownload !== null && inDownload === row.key) {
        void downloadOnly(row);
        return;
      }
      // The verb comes from the table the card paints, never from a boolean here.
      if (allows(row.card, 'play')) {
        openPlayer(row);
        return;
      }
      if (row.canWatchNow) void startWatch(row);
    },
    [
      applySituation,
      chips,
      downloadOnly,
      inDownload,
      leaveToLibrary,
      liveRows,
      openPlayer,
      removalKey,
      removeSeriesNow,
      startWatch,
      undo,
      undoKey,
    ],
  );

  /**
   * The ring's rows, and whether it is listening at all.
   *
   * The season is a fetch: while `series` is `null` there is no stop to be on, and the old
   * `enabled: … && rows.length > 0` did not merely skip the paint — it skipped the **listener**, so
   * every press made during the read was thrown away (T40 §1). The ring is installed for the whole
   * life of the screen and the presses it cannot apply yet are buffered by the hook.
   */
  const ringRows = useMemo<readonly number[]>(
    () => (series === null ? [0, 0, 0, 0] : [1, chips.length, 1, liveRows.length]),
    [chips.length, liveRows.length, series],
  );

  const ringMap = useMemo<TvStopMap>(
    () => tvSeriesStopMap(chips.length, liveRows.length),
    [chips.length, liveRows.length],
  );

  const ring = useTvFocus({
    rows: ringRows,
    layout: 'columns',
    map: ringMap,
    enabled: true,
    initial,
    onActivate: activate,
    onBack: handleBack,
  });

  /** One click, one action (T40 §1): the pointer picks the stop, then activates exactly it. */
  const focusCard = ring.focusOn;
  /** What a pointer press down does: the ring follows the cursor and drops any sub-control. */
  const focusByPointer = useCallback(
    (focus: TvFocus): void => {
      setInDownload(null);
      setInCancel(null);
      setConfirmCancel(null);
      setInDelete(null);
      focusCard(focus.row, focus.index);
    },
    [focusCard],
  );
  const activateByPointer = useCallback(
    (focus: TvFocus): void => {
      // A pointer is never "inside" a sub-control: it lands on the row, and on the row it activates
      // the row.
      focusByPointer(focus);
      activate(focus, 'pointer');
    },
    [activate, focusByPointer],
  );

  /**
   * The banner is a control now (T40 §1), not decoration: clicking the art focuses and activates the
   * still it belongs to — the one the ring is on, or the episode the screen would open on when the
   * ring is standing on a chip.
   */
  const activateFromBanner = useCallback((): void => {
    const at = ring.focused;
    const index = at !== null && at.row === EPISODE_ROW ? at.index : initialEpisodeIndex(liveRows);
    if (liveRows[index] === undefined) return;
    activateByPointer({ row: EPISODE_ROW, index });
  }, [activateByPointer, liveRows, ring.focused]);

  /* --- inside the row's actions --------------------------------------------- */

  /** Any real move of the ring leaves the sub-controls: the states must never disagree on screen. */
  const ringRow = ring.focused?.row ?? -1;
  const ringKey = ring.focused === null ? null : (liveRows[ring.focused.index]?.key ?? null);
  /** The ring is on the removal stop, which is the row below the first line (T46 §1). */
  const removeStopFocused = ring.focused !== null && ring.focused.row === REMOVE_ROW;
  useEffect(() => {
    setInDownload(null);
    setInCancel(null);
    setConfirmCancel(null);
    setInDelete(null);
    // T64: an OK on any other item disarms the trash too — the question never outlives the press.
    disarmDelete();
  }, [disarmDelete, ringKey, ringRow]);

  /**
   * The keys the ring cannot own (S2, pedido 6; T40 §5), captured on the window **before** it.
   *
   * `useTvFocus` listens on `window` in the bubble phase and deliberately swallows every arrow and
   * Enter; a capture listener on the same target runs first, and `stopPropagation` keeps the press
   * from ever reaching the ring. That is what lets `→` enter the row's action inside the still
   * instead of leaving the season sideways, `Enter` there download (or ask to cancel) without
   * navigating, and `←` come back to the still.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (inDownload !== null) {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const row = rows.find((candidate) => candidate.key === inDownload);
          if (row !== undefined) void downloadOnly(row);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInDownload(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      if (inCancel !== null) {
        // The cancellation is destructive on the api, so Enter asks first and only the second Enter
        // does it; `←` leaves the action without touching the download.
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const row = rows.find((candidate) => candidate.key === inCancel);
          if (row === undefined) return;
          if (confirmCancel === row.key) void cancelRow(row);
          else setConfirmCancel(row.key);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInCancel(null);
          setConfirmCancel(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      if (inDelete !== null) {
        // T44, the same grammar as `Cancelar`: the first Enter asks, the second deletes the file,
        // and `←` puts the ring back on the still without touching anything.
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const row = rows.find((candidate) => candidate.key === inDelete);
          if (row === undefined) return;
          // T70: once the removal owns this row, the only press it answers is the undo — the same
          // decision the card's own OK takes, so the remote never has to find the toast.
          if (row.key === removalKey) {
            if (row.key === undoKey) undo.undo();
            return;
          }
          void deleteRow(row);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInDelete(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      const focused = ring.focused;
      if (event.key !== 'ArrowRight' || focused === null || focused.row !== EPISODE_ROW) return;
      const row = liveRows[focused.index];
      if (row === undefined) return;
      // The verbs the row is really painting, from the same rule the sub-focus uses (T81). A row
      // with none of them (a future episode, a synthetic row) grows no corner.
      const offered = subfocusVerbs(row, row.key === removalKey);
      if (offered.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (offered.includes('delete')) {
        setInCancel(null);
        setConfirmCancel(null);
        setInDelete(row.key);
        return;
      }
      if (offered.includes('cancel')) {
        setInDownload(null);
        setInCancel(row.key);
        return;
      }
      setInCancel(null);
      setConfirmCancel(null);
      setInDownload(row.key);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    cancelRow,
    confirmCancel,
    deleteRow,
    downloadOnly,
    inCancel,
    inDelete,
    inDownload,
    liveRows,
    removalKey,
    ring.focused,
    rows,
    undo,
    undoKey,
  ]);

  /**
   * The sub-focus a row is **really showing** (T81), for the paint: the state, resolved against the
   * controls the row paints in this very render.
   */
  const subfocusOf = (row: TvEpisodeRow, removal: boolean): EpisodeVerb | null => {
    const asked: EpisodeVerb | null =
      inDownload === row.key
        ? 'download'
        : inCancel === row.key
          ? 'cancel'
          : inDelete === row.key
            ? 'delete'
            : null;
    if (asked === null) return null;
    return followSubfocus(asked, subfocusVerbs(row, removal));
  };

  /**
   * Keeps the focused episode **centred** in the season's band (T40 §3).
   *
   * One pass, on every stop, aiming at the middle of what the viewer sees (`focusScrollDelta`); at
   * the first and last episode the centre becomes the scroller's limit. It measures what is really
   * painted (`getBoundingClientRect`, transform included).
   */
  const pageRef = useRef<HTMLElement | null>(null);
  const centreFocused = useCallback((): void => {
    const list = pageRef.current?.querySelector<HTMLElement>(TV_SERIES_LIST_SELECTOR);
    // `[data-tv-card]` and not any `data-focused`: the row's actions keep their own visible focus
    // (`data-download-focused`/`data-cancel-focused`), and measuring one would scroll by 40px of
    // nothing.
    const card = list?.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');
    if (list == null || card == null) return;
    const delta = focusScrollDelta(card.getBoundingClientRect(), list.getBoundingClientRect(), {
      viewportHeight: window.innerHeight,
      scrollTop: list.scrollTop,
      maxScroll: list.scrollHeight - list.clientHeight,
    });
    if (delta !== 0) list.scrollTop += delta;
  }, []);

  useEffect(() => {
    if (ring.focused === null) return;
    // Synchronous on purpose: a `requestAnimationFrame` here never fires on a page the compositor is
    // not driving (measured in headless Chromium), and the ring's own pass is synchronous too.
    centreFocused();
    // Two moments the browser moves the list without the ring asking: the panel being re-laid out,
    // and the document coming back from the player.
    window.addEventListener('resize', centreFocused);
    window.addEventListener('pageshow', centreFocused);
    return () => {
      window.removeEventListener('resize', centreFocused);
      window.removeEventListener('pageshow', centreFocused);
    };
  }, [centreFocused, ring.focused, rows.length]);

  /* --- paint ---------------------------------------------------------------- */

  const backdrop = series === null ? null : (series.bannerImage ?? series.coverImage);
  const loading = data.loading && series === null;
  const title = series?.titleRomaji ?? 'Série';
  const focusedChip = ring.focused?.row === CHIP_ROW ? chips[ring.focused.index] : null;
  // `Próximo: EP 8 · sexta, 13:53` — the device's own weekday and hour (S2, pedido 7).
  const nextEpisode = series === null ? null : nextEpisodeLabel(series);
  // The "Plex-like" info block: at most four genre chips and the score badge. Both are read-only
  // facts, so they are painted as plain list items and never registered as cards.
  const genres = series === null ? [] : genreChips(series.genres);
  const score = series === null ? null : scoreBadge(series.averageScore);

  return (
    <section
      className="tv-series"
      aria-label="Série na TV"
      data-tv-series
      data-removing={removingSeries ? 'true' : 'false'}
      ref={pageRef}
    >
      {/* The art is a control (T40 §1), not decoration: a click focuses and activates the still it
          belongs to. `aria-hidden` stays because the ring is the accessible control. */}
      <div
        className="tv-series-backdrop"
        aria-hidden="true"
        data-tv-banner
        onClick={activateFromBanner}
      >
        {backdrop === null ? null : (
          <img className="tv-series-backdrop-image" src={backdrop} alt="" data-tv-backdrop />
        )}
        <div className="tv-series-scrim" />
      </div>

      {/* The screen's only written instruction is gone (S2, pedido 2): a round arrow in the top-left
          corner is what a remote user reads as "back", and it is a stop of the ring like any other. */}
      <button
        type="button"
        className="tv-series-back"
        data-tv-card
        data-tv-back
        data-card-id="back"
        data-focused={ring.isFocused(BACK_ROW, 0) ? 'true' : 'false'}
        tabIndex={-1}
        ref={ring.registerCard(BACK_ROW, 0)}
        onClick={leaveToLibrary}
        aria-label="Ir para a biblioteca"
      >
        <svg className="tv-series-back-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M14.5 4.5 7 12l7.5 7.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      <div className="tv-series-info">
        <p className="tv-series-eyebrow">
          {series === null
            ? 'Série'
            : [formatLabel(series.format), airingLabel(series.airingStatus)]
                .filter((part): part is string => part !== null)
                .join(' · ')}
        </p>
        <h1 className="tv-series-title">{title}</h1>
        {series === null ? null : <p className="tv-series-meta">{seriesMetaLine(series)}</p>}
        {nextEpisode === null ? null : (
          <p className="tv-series-next" data-tv-next>
            {nextEpisode}
          </p>
        )}

        {series === null || (genres.length === 0 && score === null) ? null : (
          <div className="tv-series-facts" data-tv-facts>
            {genres.length === 0 ? null : (
              <ul className="tv-series-genres" aria-label="Gêneros" data-tv-genres>
                {genres.map((genre) => (
                  <li className="tv-series-genre" key={genre} data-tv-genre>
                    {genre}
                  </li>
                ))}
              </ul>
            )}
            {score === null ? null : (
              <span className="tv-series-score" data-tv-score aria-label={`Nota ${score}`}>
                {score}
              </span>
            )}
          </div>
        )}

        {series === null ? null : <p className="tv-series-synopsis">{seriesSynopsis(series)}</p>}

        <div className="tv-series-chips" role="group" aria-label="Situação da série">
          {chips.map((chip, index) => (
            <button
              type="button"
              key={chip.key}
              className="tv-series-chip"
              data-tv-card
              data-chip-id={chip.key}
              data-active={chip.active ? 'true' : 'false'}
              data-focused={ring.isFocused(CHIP_ROW, index) ? 'true' : 'false'}
              tabIndex={-1}
              ref={ring.registerCard(CHIP_ROW, index)}
              onPointerDown={() => focusByPointer({ row: CHIP_ROW, index })}
              onClick={() => activateByPointer({ row: CHIP_ROW, index })}
              aria-pressed={chip.active}
              aria-label={chip.label}
            >
              <span className="tv-series-chip-label">{chip.label}</span>
            </button>
          ))}
        </div>

        <p className="tv-series-chip-hint" data-tv-chip-hint>
          {removeStopFocused
            ? 'tira a série da biblioteca; os arquivos ficam no disco'
            : (focusedChip?.description ?? 'escolha uma situação para o tracker')}
        </p>

        {/* The series' own destructive verb (T44, one press since T54), the last stop of the left
            column. It sits outside the `Situação da série` group on purpose: it is not a situation. */}
        {series === null ? null : (
          <div className="tv-series-removal" data-tv-removal-surface>
            <button
              type="button"
              className="tv-series-chip tv-series-remove"
              data-tv-card
              data-tv-remove-series
              data-focused={removeStopFocused ? 'true' : 'false'}
              data-removing={removingSeries ? 'true' : 'false'}
              tabIndex={-1}
              ref={ring.registerCard(REMOVE_ROW, 0)}
              onPointerDown={() => focusByPointer({ row: REMOVE_ROW, index: 0 })}
              onClick={() => {
                focusByPointer({ row: REMOVE_ROW, index: 0 });
                void removeSeriesNow();
              }}
              aria-label="Remover da biblioteca"
            >
              {removingSeries ? 'Removendo…' : 'Remover da biblioteca'}
            </button>
          </div>
        )}

        {notice === null ? null : (
          <p className="tv-series-notice" role="alert">
            {notice}
          </p>
        )}

        {flash === null ? null : (
          <p className="tv-series-flash" role="status" data-tone="success">
            {flash}
          </p>
        )}
      </div>

      <section className="tv-series-episodes" aria-label="Episódios">
        <div className="tv-series-episodes-head">
          <h2 className="tv-series-episodes-heading">Episódios</h2>
          {/* The actions, in one line, the bullet doing the separating (S2, pedido 6). */}
          <p className="tv-series-legend" data-tv-legend>
            {EPISODE_ACTION_LEGEND}
          </p>
        </div>
        <ol className="tv-series-list" data-tv-shelf>
          {rows.map((row) => {
            const here = pending !== null && pending.key === row.key ? pending : null;
            // T53: the reason under a failed action, printed as its own line instead of being
            // folded into the title (the blocklist reason is the whole point of that 409).
            const reason = here !== null && here.phase === 'error' ? (here.detail ?? null) : null;
            const awaitingConfirm = confirmCancel === row.key;
            const stop = stopIndex.get(row.key) ?? null;
            /**
             * T70: the removal owns this card — the write, the proof, the read that paints the
             * answer, and the undo window that follows. One state, worn for its whole length.
             */
            const removal = removalKey === row.key;
            const undoing = undoKey === row.key;
            /** T81: the sub-focus the card is really showing, for the three corner markers. */
            const subfocus = subfocusOf(row, removal);
            /**
             * The sentence the still prints. The screen's own pending message wins (it says what
             * *this* press is doing), then the row's own copy (`stillNote`), then nothing — the
             * circle and the trash's own state speak in that case.
             */
            const note = row.upcoming ? 'Em breve' : row.note;
            const noteTone = row.upcoming ? 'soon' : 'action';
            const cardLabel = [
              row.code,
              row.title,
              removal ? (undoing ? 'removido, desfazer' : 'removendo o arquivo') : row.orb.label,
              note === null || removal ? null : note,
            ]
              .filter((part): part is string => part !== null)
              .join(', ');
            const downloadPercent = percents.get(row.key) ?? null;
            return (
              <li
                key={row.key}
                className="tv-series-item-wrap"
                data-removing={removal ? 'true' : 'false'}
                data-undo={undoing ? 'true' : 'false'}
                aria-busy={removal ? 'true' : 'false'}
              >
                {/*
                  The row is the card (onda 4): one `EpisodeCard`, its `state` from
                  `deriveEpisodeCardState` and its controls from `actionsFor`. The screen supplies
                  only the still's artwork, the circle, the seal and the ring's markers.
                */}
                <EpisodeCard
                  ref={stop === null ? undefined : ring.registerCard(EPISODE_ROW, stop)}
                  state={row.card}
                  title={row.title}
                  handlers={{
                    play: () => openPlayer(row),
                    download: () => void downloadOnly(row),
                    // The pointer gets the same two steps as the remote: ask, then do it.
                    cancel: () =>
                      confirmCancel === row.key ? void cancelRow(row) : askCancel(row),
                    delete: () => void deleteRow(row),
                    undo: () => undo.undo(),
                    retry: () => retryRow(row),
                  }}
                  still={{
                    episodeKey: row.key,
                    code: row.code,
                    seriesTitle: series?.titleRomaji ?? undefined,
                    label: cardLabel,
                    focused: stop !== null && ring.isFocused(EPISODE_ROW, stop),
                    subfocus,
                    armed: armedDelete === row.key,
                    confirming: awaitingConfirm,
                    pending: here?.phase ?? 'none',
                    pendingNote: here?.message ?? null,
                    note,
                    noteTone,
                    detail: reason,
                    seal: row.seal,
                    onPointerDown:
                      stop === null
                        ? undefined
                        : () => focusByPointer({ row: EPISODE_ROW, index: stop }),
                    onClick:
                      stop === null
                        ? undefined
                        : () => activateByPointer({ row: EPISODE_ROW, index: stop }),
                    media: (
                      <>
                        {row.thumbUrl === null ? (
                          <span className="tv-series-thumb-fallback" aria-hidden="true">
                            {row.number}
                          </span>
                        ) : (
                          <img
                            className="tv-series-thumb-image"
                            src={row.thumbUrl}
                            alt=""
                            loading="lazy"
                            data-tv-thumb
                          />
                        )}
                        {row.percent === null ? null : (
                          <span
                            className="tv-series-thumb-bar"
                            style={{ width: `${row.percent}%` }}
                            data-tv-progress
                          />
                        )}
                      </>
                    ),
                    orb: <EpisodeOrbView orb={row.orb} downloadPercent={downloadPercent} />,
                  }}
                />
              </li>
            );
          })}
        </ol>
      </section>

      {data.error === null ? null : (
        <p className="tv-series-status" role="alert">
          Não foi possível carregar a série: {data.error.message}
        </p>
      )}

      {loading ? (
        <p className="tv-series-status" role="status">
          Carregando…
        </p>
      ) : null}

      {!loading && data.error === null && backendReady && rows.length === 0 ? (
        <p className="tv-series-status" role="status">
          Esta série ainda não tem episódios.
        </p>
      ) : null}

      {/* The second chance (T54): it appears after the write, and it is the only undo on the screen. */}
      <UndoToast
        className="undo-toast--tv"
        notice={undo.notice}
        phase={undo.phase}
        error={undo.error}
        onUndo={undo.undo}
      />
    </section>
  );
}

/** Re-exported for the screen's callers and its tests (the row is derived, never re-decided). */
export { episodeRow } from './episode/row';
export type { TvEpisodeRow, EpisodeControl };
