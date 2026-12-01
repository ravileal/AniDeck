import { useEffect, useMemo, useState } from 'react';
import { fetchSeries } from '../../api/series';
import type { SeriesDTO } from '../../api/types';
import { errorList } from './copy';
import { seriesOptionsOf } from './form';

/** The library list behind the preview selector. Its own read: a failure there never blanks the rules. */
export interface SeriesList {
  series: SeriesDTO[];
  seriesError: string | null;
  options: { value: number; label: string }[];
}

export function useSeriesList(): SeriesList {
  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [seriesError, setSeriesError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSeries({ signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) setSeries(rows);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setSeriesError(errorList(error)[0] ?? 'Erro ao carregar');
      });
    return () => controller.abort();
  }, []);

  const options = useMemo(() => seriesOptionsOf(series), [series]);
  return { series, seriesError, options };
}
