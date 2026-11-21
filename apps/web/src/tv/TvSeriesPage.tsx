import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import { canCancel } from '../api/queue';
import { confirmEpisodeRemoval, awaitEpisodeAction } from '../api/series';
import { playbackTarget } from '../player/playbackTarget';
import {
  formatLabel,
  airingLabel,
  episodeKey,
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
  watchStartNotice,
} from './seriesNavigation';
import type { SeriesSituation } from './seriesNavigation';
import { useTvFocus } from './useTvFocus';
import type { TvFocus, TvStopMap } from './useTvFocus';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';
import { tvPlayState } from './tvPlayState';
import { DELETE_ARM_MS, UndoToast, useUndoWindow } from '../components/undo';
import type { UndoNotice } from '../components/undo';
import {
  cancelDownload,
  deleteEpisodeFile,
  patchTracking,
  removeTvSeries,
  watchEpisode,
} from './tvSeriesApi';
import type { TrackingFlags } from './tvSeriesApi';
import { EpisodeList } from './episode/EpisodeList';
import { allows } from './episode/actions';
import { episodeRow } from './episode/row';
import type { EpisodeControl, TvEpisodeRow } from './episode/row';
import { useDownloadPercents } from './episode/useDownloadPercents';
import {
  BACK_ROW,
  CHIP_ROW,
  EPISODE_ROW,
  REMOVE_ROW,
  REMOVAL_ANIMATION_MS,
  removalNotice,
  seriesChips,
  tvSeriesStopMap,
} from './tvSeriesScreen';
import type { TvChip } from './tvSeriesScreen';
import { useEpisodeData } from './episode/useEpisodeData';
import { useRowSubfocus } from './episode/useRowSubfocus';
import type { RowSubfocus } from './episode/useRowSubfocus';
import { useWatchWait } from './episode/useWatchWait';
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
    };
  }, []);

  /**
   * "Assistir enquanto baixa", from the sofa: the wait lives in its own hook (`useWatchWait.ts`), so
   * the screen only says which episode and what to do when the player can finally open it.
   */
  const wait = useWatchWait({
    seriesId,
    alive,
    onFailure: (key: string, message: string) => setPending({ key, phase: 'error', message }),
  });
  const { stop: stopPolling, begin: beginWait } = wait;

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

  /** Starts the wait for one row, opening the player on the answer that finally mounts. */
  const beginWatch = useCallback(
    (row: TvEpisodeRow): void => {
      if (row.episodeId === null) return;
      const episodeId: number = row.episodeId;
      beginWait({ key: row.key, episodeId, season: row.season, number: row.number }, (playback) =>
        openPlayer({ ...row, answer: playback }),
      );
    },
    [beginWait, openPlayer],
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

  /** The removal write is in flight; a second press must not send another DELETE. */
  const [removingSeries, setRemovingSeries] = useState(false);

  /**
   * The corners of a row: `→` into a control, the cancellation's question, and every path that
   * clears them (`useRowSubfocus.ts`). The ref is the seam for the calls the removal has to make
   * before the hook exists — `deleteRow` is written above it, and a state it cannot reach is worse
   * than a ref it reads.
   */
  const subfocusRef = useRef<RowSubfocus | null>(null);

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
        subfocusRef.current?.answerCancel();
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
      subfocusRef.current?.enter(row.key, 'delete');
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
      subfocusRef.current?.enter(row.key, 'delete');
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
    const entering = subfocusRef.current?.current() ?? null;
    // `←` inside the trash or the cancel corner goes back to the still; everything else is the way
    // out of the screen (as it always was: an entered download does not trap the key).
    if (entering !== null && entering.verb !== 'download') {
      if (entering.verb === 'delete') disarmDelete();
      subfocusRef.current?.leave();
      return;
    }
    leaveToLibrary();
  }, [disarmDelete, leaveToLibrary]);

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

  /**
   * The OK of a row (T83 §1): a file the player has not answered for **grants** `play` — the absence
   * of an answer is not a refusal — and there is no URL to open yet. The press then asks the api for
   * the episode (`POST …/watch`, the same request `Baixar` makes) instead of doing nothing at all.
   */
  const activateRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (allows(row.card, 'play') && row.answer !== null) {
        openPlayer(row);
        return;
      }
      void startWatch(row);
    },
    [openPlayer, startWatch],
  );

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
      const entering = subfocusRef.current?.current() ?? null;
      if (
        source === 'key' &&
        entering !== null &&
        entering.verb === 'download' &&
        entering.key === row.key
      ) {
        void downloadOnly(row);
        return;
      }
      // The verb comes from the table the card paints, never from a boolean here.
      if (allows(row.card, 'play')) {
        activateRow(row);
        return;
      }
      if (row.canWatchNow) void startWatch(row);
    },
    [
      activateRow,
      applySituation,
      chips,
      downloadOnly,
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

  /**
   * Every press on a row's own control counts as the viewer taking the screen (T83 §3).
   *
   * The ring follows the screen's "on deck" episode until the first interaction, because the first
   * paint's answer is not the answer of a moment later. A press on a control moves nothing, so it
   * used to leave that flag down — and the season read that follows a removal could carry the ring
   * to another episode 375 ms in (measured on the TV). Pressing is steering; `claim` says so.
   */
  const press = useCallback(
    (action: () => void) => (): void => {
      ring.claim();
      action();
    },
    [ring.claim],
  );

  /** One click, one action (T40 §1): the pointer picks the stop, then activates exactly it. */
  const focusCard = ring.focusOn;
  /** What a pointer press down does: the ring follows the cursor and drops any sub-control. */
  const focusByPointer = useCallback(
    (focus: TvFocus): void => {
      subfocusRef.current?.clear();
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
    // T64: an OK on any other item disarms the trash too — the question never outlives the press.
    // (The corners themselves are cleared by `useRowSubfocus`, on the same two values.)
    disarmDelete();
  }, [disarmDelete, ringKey, ringRow]);

  /**
   * The corners of a row, and the remote's grammar inside them (`→`, `OK`, `←`, the cancellation's
   * question). One state machine, one place to clear it.
   */
  const subfocus = useRowSubfocus({
    rows,
    focused: ring.focused,
    removalKey,
    undoKey,
    rowAt: (index: number) => liveRows[index],
    episodeRow: EPISODE_ROW,
    claim: ring.claim,
    onDownload: (row: TvEpisodeRow) => void downloadOnly(row),
    onCancel: (row: TvEpisodeRow) => void cancelRow(row),
    onDelete: (row: TvEpisodeRow) => void deleteRow(row),
    onUndo: () => undo.undo(),
  });
  subfocusRef.current = subfocus;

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

      <EpisodeList
        rows={rows}
        ring={{
          stopOf: (key: string) => stopIndex.get(key) ?? null,
          registerCard: ring.registerCard,
          isFocused: ring.isFocused,
        }}
        subfocus={subfocus}
        removal={{ key: removalKey, undoKey, busyKey: removingDelete }}
        pending={pending}
        armedKey={armedDelete}
        seriesTitle={series?.titleRomaji ?? undefined}
        press={press}
        actions={{
          activate: activateRow,
          download: (row: TvEpisodeRow) => void downloadOnly(row),
          cancel: subfocus.pressCancel,
          delete: (row: TvEpisodeRow) => void deleteRow(row),
          undo: undo.undo,
          retry: retryRow,
          focusAt: focusByPointer,
          activateAt: activateByPointer,
        }}
      />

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

/**
 * The screen's vocabulary, re-exported where its callers and its tests already import it: the chips,
 * the stop graph the remote walks, and the two timings the removal shares with the toast. The
 * definitions live in `tvSeriesScreen.ts` since T83 §6 — this file is the orchestration.
 */
export {
  BACK_ROW,
  CHIP_ROW,
  EPISODE_ROW,
  REMOVE_ROW,
  REMOVAL_ANIMATION_MS,
  removalNotice,
  seriesChips,
  tvSeriesStopMap,
} from './tvSeriesScreen';
export type { TvChip } from './tvSeriesScreen';
/** The armed window is the shared one (T64): `DELETE_ARM_MS` in `components/undo`. */
export { DELETE_ARM_MS } from '../components/undo';
