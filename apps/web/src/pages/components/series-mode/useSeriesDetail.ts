import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../../api/client';
import { fetchSeriesDetail } from '../../../api/series';
import type { SeriesDetailDTO } from '../../../api/types';

/**
 * `GET /api/v1/series/:id`, with the abort/ignore dance written once.
 *
 * Three dialogs need the episode list of one series — the mode dialog (to know whether there is a
 * backlog), the episode menu (to list it) and the removal dialog (to count the files) — and all
 * three need the same three states around it: in flight, failed with the api's own sentence, or
 * answered. The answer is cleared the moment the target changes: a dialog that painted the previous
 * series' episodes while the new read was on the wire would be a guess, and a wrong one.
 */

export interface SeriesDetailRead {
  /** The api's answer, or `null` while it is being read (or when it failed). */
  detail: SeriesDetailDTO | null;
  loading: boolean;
  /** The api's own sentence for a failed read, or `null`. */
  error: string | null;
  /** Runs the read again (the dialogs' "Tentar novamente"). */
  reload: () => void;
}

export function useSeriesDetail(seriesId: number | null): SeriesDetailRead {
  const [detail, setDetail] = useState<SeriesDetailDTO | null>(null);
  const [loading, setLoading] = useState(seriesId !== null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);

  useEffect(() => {
    setDetail(null);
    setError(null);

    if (seriesId === null) {
      setLoading(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    setLoading(true);

    fetchSeriesDetail(seriesId, { signal: controller.signal }).then(
      (result) => {
        if (!active) return;
        setDetail(result);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(toApiError(reason).message);
        setLoading(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [seriesId, token]);

  const reload = useCallback((): void => setToken((current) => current + 1), []);

  return { detail, loading, error, reload };
}
