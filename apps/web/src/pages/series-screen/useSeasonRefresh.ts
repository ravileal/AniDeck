import { useEffect, useRef } from 'react';
import type { QueueItemDTO } from '../../api/types';
import { SEASON_REFRESH_WINDOW_MS, seasonQueueSignature } from './seasonStream';
import type { RowActions } from './useRowActions';
import type { RowBusy } from './useRowBusy';
import type { SeriesDetailState } from './useSeriesDetail';

/**
 * The season read's coalescer: turns a burst of `queue` frames into at most one read per window.
 *
 * The screen's rows are drawn from the season read, not from the queue frame, so a frame that
 * changes a row of this season has to buy a read. Frames arrive several times a second while a
 * torrent is prepared and imported, and the user's own writes race with them, so the read is
 * deliberately lazy:
 *
 * - the payload on screen came from the same api a moment ago, so the first signature is adopted
 *   as the baseline and buys no read;
 * - a different signature marks a change pending and arms one window; frames inside it only mark
 *   pending, so a burst of N frames buys one read, on the trailing edge, carrying the burst's last
 *   state;
 * - one read runs at a time — a change that lands during it waits, and the read that saw it arms
 *   the next window when it settles;
 * - while the user owns the screen (a row write is in flight, a modal is open) nothing is read;
 *   the release reads at once, so the newest state is applied as soon as the gesture ends;
 * - a season read that started after the frame arrived already carries it, so the deferred read is
 *   dropped instead of duplicating it (the write's own read, `useSeriesDetail.loading`).
 *
 * Every value is read through a ref: the effects depend on the derived signature and the hold flag,
 * never on a callback identity, so a parent's inline arrow cannot restart the window or duplicate
 * a read.
 */
export interface SeasonRefreshOptions {
  /** The queue stream's rows; `null` before the first `queue` frame. */
  items: readonly QueueItemDTO[] | null;
  seriesId: number;
  /** The season on screen; `null` until the series read answers. */
  season: number | null;
  /** Re-reads the season; settles when that read has landed. */
  refresh: () => Promise<unknown>;
  /** The user owns the screen: a row write is in flight or a modal/picker is open. */
  hold: boolean;
  /** A season read is in flight; a read that starts after a frame covers that frame. */
  seasonRead?: boolean;
  /** How long a burst of frames is absorbed. Defaults to `SEASON_REFRESH_WINDOW_MS`. */
  windowMs?: number;
}

export function useSeasonRefresh(options: SeasonRefreshOptions): void {
  const {
    items,
    seriesId,
    season,
    refresh,
    hold,
    seasonRead = false,
    windowMs = SEASON_REFRESH_WINDOW_MS,
  } = options;
  const signature = season === null ? null : seasonQueueSignature(items, seriesId, season);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const holdRef = useRef(hold);
  holdRef.current = hold;
  const seasonReadRef = useRef(seasonRead);
  seasonReadRef.current = seasonRead;
  const windowMsRef = useRef(windowMs);
  windowMsRef.current = windowMs;

  /** The signature the last read started from, or the baseline adopted when the screen mounted. */
  const lastReadRef = useRef<string | null>(null);
  /** The signature that changed but has not been read yet; `null` when nothing is owed. */
  const pendingRef = useRef<string | null>(null);
  /** `readSeqRef` at the moment the pending signature was recorded. */
  const pendingSeqRef = useRef(0);
  /** Counts the season reads this hook has seen start; a newer read covers older frames. */
  const readSeqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const holdPrevRef = useRef(hold);
  const seasonReadPrevRef = useRef(seasonRead);

  /** Schedules the trailing read, unless one is already booked. */
  const arm = (delay: number): void => {
    if (!mountedRef.current || timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      startRead();
    }, delay);
  };

  /** Starts the one read this hook may have in flight, if the user and the transport allow it. */
  const startRead = (): void => {
    if (!mountedRef.current) return;
    if (pendingRef.current === null) return;
    if (holdRef.current || inFlightRef.current) return;
    // A second concurrent read of the same season is aborted by `useApi`; wait for this one.
    if (seasonReadRef.current) {
      arm(windowMsRef.current);
      return;
    }

    const startedFrom = pendingRef.current;
    pendingRef.current = null;
    lastReadRef.current = startedFrom;
    inFlightRef.current = true;

    const settle = (): void => {
      if (!mountedRef.current) return;
      inFlightRef.current = false;
      // A frame arrived while this read was running: it describes a state this read does not
      // carry, so it gets its own window now.
      if (pendingRef.current !== null && !holdRef.current) arm(windowMsRef.current);
    };
    void Promise.resolve()
      .then(() => refreshRef.current())
      .then(settle, settle);
  };

  /*
   * Adoption and change detection. `signature === null` is "no queue frame yet"; the first real
   * signature is the payload already on screen, so it becomes the baseline without a read. A later
   * signature equal to the one the last read started from (or to the baseline) is not news.
   */
  useEffect(() => {
    if (signature === null) return;
    if (lastReadRef.current === null) {
      lastReadRef.current = signature;
      return;
    }
    if (signature === lastReadRef.current) {
      pendingRef.current = null;
      return;
    }
    pendingRef.current = signature;
    pendingSeqRef.current = readSeqRef.current;
    if (holdRef.current || inFlightRef.current) return;
    arm(windowMsRef.current);
  }, [signature]);

  /*
   * A season read that started after the frame arrived carries a payload at least as new as it, so
   * the deferred read is not owed any more: the signature is adopted and its timer dropped.
   */
  useEffect(() => {
    const wasReading = seasonReadPrevRef.current;
    seasonReadPrevRef.current = seasonRead;
    if (!seasonRead || wasReading) return;
    readSeqRef.current += 1;
    if (pendingRef.current === null) return;
    if (readSeqRef.current <= pendingSeqRef.current) return;
    lastReadRef.current = pendingRef.current;
    pendingRef.current = null;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [seasonRead]);

  /*
   * The release: when the user's gesture ends, the deferred frame is applied at once instead of
   * waiting a window (the newest state is what the gesture's own answer should be read against).
   * The read is left to a zero-delay macro task so the write's own render, its `loading` state and
   * the effect above all land first — that is what lets a covering read cancel this one.
   */
  useEffect(() => {
    const wasHolding = holdPrevRef.current;
    holdPrevRef.current = hold;
    if (!wasHolding || hold) return;
    if (pendingRef.current === null || inFlightRef.current) return;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    arm(0);
  }, [hold]);

  /*
   * No timer may survive the page. A read that resolves after unmount settles into `settle`, which
   * checks `mountedRef` before touching anything else.
   */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);
}

/**
 * Wires the coalescer to the series screen's own state.
 *
 * A file removal is a row write — `useFileRemoval` calls `begin`/`end` — so `busy.key` already
 * covers it; a picker open is the other way the user owns the screen.
 */
export function useSeasonRefreshFor(
  detail: SeriesDetailState,
  busy: RowBusy,
  rows: RowActions,
): void {
  useSeasonRefresh({
    items: detail.queueItems,
    seriesId: detail.series?.id ?? 0,
    season: detail.series?.season ?? null,
    refresh: detail.refresh,
    // A read that started after the frame already covers it — the write's own read counts too.
    seasonRead: detail.loading,
    hold: busy.key !== null || rows.downloadEpisode !== null || rows.optionsEpisode !== null,
  });
}
