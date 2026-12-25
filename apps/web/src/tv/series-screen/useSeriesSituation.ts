import { useCallback, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { toApiError } from '../../api/client';
import { toggledTracking } from '../seriesNavigation';
import { patchTracking } from '../tvSeriesApi';
import type { TrackingFlags, TvSeriesDetail } from '../tvSeriesApi';

/**
 * The monitor toggle's one truth (T37/S2, spec 69): `tracking` is the optimistic copy,
 * `liveTracking` is what the toggle paints, `confirmedRef` is the last server-confirmed state
 * (synced from the series until the first toggle and updated on success), and the sequence guard
 * makes an older answer or refusal a no-op. `trackingRef` lets two presses in the same frame
 * compare against the copy the first one installed. `notice` is the refusal (`alert`), `flash` is
 * the accent confirmation, and `clearMessages` clears both before a write.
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
  /** Flips monitoring optimistically, restoring the last confirmed flags on refusal. */
  toggleMonitoring: () => void;
}

const baseTracking = (series: TvSeriesDetail | null): TrackingFlags =>
  series === null
    ? { monitored: false, autoDownload: false }
    : { monitored: series.monitored, autoDownload: series.autoDownload };

export function useSeriesSituation(
  seriesId: number,
  series: TvSeriesDetail | null,
): SeriesSituationState {
  const [tracking, setTracking] = useState<TrackingFlags | null>(null);
  const liveTracking = tracking ?? baseTracking(series);
  const trackingRef = useRef<TrackingFlags>(liveTracking),
    requestSeq = useRef(0),
    confirmedRef = useRef<TrackingFlags>(liveTracking);
  if (tracking === null) trackingRef.current = confirmedRef.current = liveTracking;

  const [notice, setNotice] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const clearMessages = useCallback((): void => {
    setNotice(null);
    setFlash(null);
  }, []);

  const toggleMonitoring = useCallback((): void => {
    const next = toggledTracking(trackingRef.current);
    const seq = ++requestSeq.current;
    // Optimistic: the toggle changes under the viewer's finger, and goes back if the api refuses.
    trackingRef.current = next;
    setTracking(next);
    setNotice(null);
    void patchTracking(seriesId, next).then(
      (answer) => {
        if (requestSeq.current !== seq) return;
        confirmedRef.current = trackingRef.current = answer;
        setTracking(answer);
      },
      (reason: unknown) => {
        if (requestSeq.current !== seq) return;
        trackingRef.current = confirmedRef.current;
        setTracking(confirmedRef.current);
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
