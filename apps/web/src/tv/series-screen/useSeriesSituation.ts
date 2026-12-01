import { useCallback, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { toApiError } from '../../api/client';
import { situationFlags } from '../seriesNavigation';
import type { SeriesSituation } from '../seriesNavigation';
import { patchTracking } from '../tvSeriesApi';
import type { TrackingFlags, TvSeriesDetail } from '../tvSeriesApi';

/**
 * The situation chips' one truth: what the tracker is doing with this series (T37/S2).
 *
 * `tracking` is the screen's optimistic copy — the chip changes under the viewer's finger and goes
 * back if the api refuses — and `liveTracking` is what the chips are painted from: that copy while
 * it exists, the season's own flags until then. The ref exists because two presses in the same
 * frame must compare against the copy the first one just installed, not against the render's.
 *
 * The screen's two messages live here too, because every write on the screen speaks through them:
 * `notice` is the refusal (the `alert` line), `flash` is what the screen just did in the accent
 * tone (a cancelled download), and `clearMessages` is the pair cleared together before a write.
 */
export interface SeriesSituationState {
  /** What the chips paint: the optimistic flags, or the season's own while there are none. */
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
  /** Applies one situation optimistically, and puts the previous one back if the api refuses. */
  applySituation: (situation: SeriesSituation) => void;
}

export function useSeriesSituation(
  seriesId: number,
  series: TvSeriesDetail | null,
): SeriesSituationState {
  const [tracking, setTracking] = useState<TrackingFlags | null>(null);
  const trackingRef = useRef<TrackingFlags | null>(null);
  const liveTracking: TrackingFlags =
    tracking ??
    (series === null
      ? { monitored: false, autoDownload: false }
      : { monitored: series.monitored, autoDownload: series.autoDownload });
  trackingRef.current = liveTracking;

  const [notice, setNotice] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const clearMessages = useCallback((): void => {
    setNotice(null);
    setFlash(null);
  }, []);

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

  return {
    liveTracking,
    trackingRef: trackingRef as RefObject<TrackingFlags>,
    notice,
    flash,
    setNotice,
    setFlash,
    clearMessages,
    applySituation,
  };
}
