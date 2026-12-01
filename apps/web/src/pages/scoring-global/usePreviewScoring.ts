import { useCallback, useEffect, useState } from 'react';
import { cleanProfile, previewGlobalScoring } from '../../api/scoring';
import type { ScoringPreviewDTO } from '../../api/scoring';
import { errorList } from './copy';
import { PREVIEW_DEBOUNCE_MS } from './constants';
import type { FormProfile } from './types';

/**
 * The preview: one series, re-scored against the form's current rules, debounced over every edit.
 *
 * The aborted controller of the previous run is what makes a fast edit safe: an answer that lands
 * after a newer keystroke is dropped instead of painting the ranking of a profile nobody sees.
 */
export interface PreviewScoring {
  selectedSeriesId: number | null;
  previewEpisode: number | null;
  preview: ScoringPreviewDTO | null;
  previewing: boolean;
  previewErrors: string[];
  /** Another entry means another next-missing episode (T14.2). */
  selectSeries: (seriesId: number) => void;
  changeEpisode: (episode: number) => void;
}

export function usePreviewScoring(profile: FormProfile | null): PreviewScoring {
  const [selectedSeriesId, setSelectedSeriesId] = useState<number | null>(null);
  const [previewEpisode, setPreviewEpisode] = useState<number | null>(null);
  const [preview, setPreview] = useState<ScoringPreviewDTO | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewErrors, setPreviewErrors] = useState<string[]>([]);

  useEffect(() => {
    if (profile === null || selectedSeriesId === null) {
      setPreview(null);
      setPreviewing(false);
      return;
    }

    const controller = new AbortController();
    setPreview(null);
    setPreviewErrors([]);
    setPreviewing(true);
    const timer = setTimeout(() => {
      void previewGlobalScoring(selectedSeriesId, cleanProfile(profile), {
        signal: controller.signal,
        ...(previewEpisode === null ? {} : { episode: previewEpisode }),
      })
        .then((dto) => {
          if (!controller.signal.aborted) setPreview(dto);
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setPreviewErrors(errorList(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewing(false);
        });
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [profile, selectedSeriesId, previewEpisode]);

  const selectSeries = useCallback((seriesId: number): void => {
    setSelectedSeriesId(seriesId);
    setPreviewEpisode(null);
  }, []);

  const changeEpisode = useCallback((episode: number): void => setPreviewEpisode(episode), []);

  return {
    selectedSeriesId,
    previewEpisode,
    preview,
    previewing,
    previewErrors,
    selectSeries,
    changeEpisode,
  };
}
