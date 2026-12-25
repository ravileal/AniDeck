import { useCallback, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { toApiError } from '../../api/client';
import { toggledTracking } from '../seriesNavigation';
import { patchTracking } from '../tvSeriesApi';
import type { TrackingFlags, TvSeriesDetail } from '../tvSeriesApi';

/**
 * The monitor toggle's one truth: what the tracker is doing with this series (T37/S2, spec 69).
 *
 * `tracking` is the screen's optimistic copy — the toggle changes under the viewer's finger and
 * goes back if the api refuses — and `liveTracking` is what the toggle is painted from: that copy
 * while it exists, the season's own flags until then. The ref exists because two presses in the
 * same frame must compare against the copy the first one just installed, not against the render's;
 * it is updated synchronously when the toggle starts and when the api answers; a sequence guard
 * makes an older answer or refusal a no-op.
 *
 * The screen's two messages live here too, because every write on the screen speaks through them:
 * `notice` is the refusal (the `alert` line), `flash` is what the screen just did in the accent
 * tone (a cancelled download), and `clearMessages` is the pair cleared together before a write.
 */
export interface SeriesSituationState {
  /** What the toggle paints: the optimistic flags, or the season's own while there are none. */
  liveTracking: TrackingFlags;
  /** The same value, read by the write that must not act on a stale render. */
  trackingRef: RefObject<TrackingFlags>;
  /** The refusal line, in the api's words. */
  notice: string | null;
  /** What the screen just did, in the accent tone — not an error. */
  flash: string | null;
  setNotice: (value: string | null) => void;
  setFlash: (value: string | null) => void;
  /** Drops both messages in one commit: the write is about to speak for itself. */
  clearMessages: () => void;
  /** Flips monitoring optimistically, and puts the previous flags back if the api refuses. */
  toggleMonitoring: () => void;
}

export function useSeriesSituation(
  seriesId: number,
  series: TvSeriesDetail | null,
): SeriesSituationState {
  const [tracking, setTracking] = useState<TrackingFlags | null>(null);
  const liveTracking: TrackingFlags =
    tracking ??
    (series === null
      ? { monitored: false, autoDownload: false }
      : { monitored: series.monitored, autoDownload: series.autoDownload });
  const trackingRef = useRef<TrackingFlags>(liveTracking),
    requestSeq = useRef(0);
  trackingRef.current = liveTracking;

  const [notice, setNotice] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const clearMessages = useCallback((): void => {
    setNotice(null);
    setFlash(null);
  }, []);

  const toggleMonitoring = useCallback((): void => {
    const previous = trackingRef.current;
    const next = toggledTracking(previous);
    const seq = ++requestSeq.current;
    // Optimistic: the toggle changes under the viewer's finger, and goes back if the api refuses.
    trackingRef.current = next;
    setTracking(next);
    setNotice(null);
    void patchTracking(seriesId, next).then(
      (answer) => {
        if (requestSeq.current !== seq) return;
        trackingRef.current = answer;
        setTracking(answer);
      },
      (reason: unknown) => {
        if (requestSeq.current !== seq) return;
        trackingRef.current = previous;
        setTracking(previous);
        setNotice(`Não foi possível mudar a situação: ${toApiError(reason).message}`);
      },
    );
  }, [seriesId]);

  return {
    liveTracking,
    trackingRef,
    notice,
    flash,
    setNotice,
    setFlash,
    clearMessages,
    toggleMonitoring,
  };
}
