import { useCallback, useEffect, useRef, useState } from 'react';
import { toApiError } from '../api/client';
import type { ApiError } from '../api/client';

/**
 * Minimal data hook for the shell: `{data, error, loading, reload}` with no cache library.
 *
 * The contract with the caller is:
 * - the loader receives the effect's `AbortSignal`, so fetch is cancelled on unmount/reload;
 * - a rejected loader becomes an `ApiError` (never a raw throw) in `error`;
 * - `reload()` re-runs the same loader, keeping the previous data visible while it loads (that is
 *   what makes "Tentar novamente" feel instant instead of blanking the screen);
 * - responses that arrive after unmount are ignored.
 *
 * `deps` behaves like an effect dependency list: pass the values the loader closes over (a series
 * id, a filter). The loader itself is read through a ref, so an inline arrow does not re-fetch on
 * every render — that is the whole point of not having a cache library here.
 */
export type ApiLoader<T> = (signal: AbortSignal) => Promise<T>;

export interface ApiState<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
}

export function useApi<T>(loader: ApiLoader<T>, deps: readonly unknown[] = []): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [generation, setGeneration] = useState(0);

  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setLoading(true);
    setError(null);

    loaderRef.current(controller.signal).then(
      (result) => {
        if (!active) return;
        setData(result);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(toApiError(reason));
        setLoading(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [generation, ...deps]);

  const reload = useCallback(() => {
    setGeneration((current) => current + 1);
  }, []);

  return { data, error, loading, reload };
}
