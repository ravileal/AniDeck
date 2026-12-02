import { useMemo } from 'react';
import { fetchSeasonalAnime, seasonWindowFor } from '../../../api/series';
import type { SeriesDTO } from '../../../api/types';
import { useApi } from '../../../state/useApi';

/**
 * The cour the library is watching, and its read (T42, T-H6).
 *
 * The window is the calendar season plus the year of the airing series when there is one; it is
 * recomputed only when the library changes, so the seasonal read does not re-run on every render
 * (and every countdown tick). The answer keeps the previous cour visible while a new one loads,
 * exactly like the library read — that is `useApi`'s contract, and this hook only hands it the
 * window it should ask for.
 */
export function useSeasonalRead(series: readonly SeriesDTO[]) {
  const window = useMemo(() => seasonWindowFor(series), [series]);
  const seasonal = useApi(
    (signal) => fetchSeasonalAnime(window, { signal }),
    [window.season, window.year],
  );
  return { window, ...seasonal };
}
