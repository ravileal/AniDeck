import { useCallback, useEffect, useRef, useState } from 'react';
import { toApiError } from '../api/client';
import type { ApiError } from '../api/client';

/**
 * Minimal data hook for the shell: `{data, error, loading, reload}` with no cache library.
 *
 * The contract with the caller is:
 * - the loader receives the effect's `AbortSignal`, so fetch is cancelled on unmount/reload;
 * - a rejected loader becomes an `ApiError` (never a raw throw) in `error`, and that failure stays
 *   observable until a read succeeds — the previous data is kept on screen while a retry runs, and
 *   without the error that stale value would look like a fresh success;
 * - `reload()` re-runs the same loader, keeping the previous data visible while it loads (that is
 *   what makes "Tentar novamente" feel instant instead of blanking the screen), and returns a promise
 *   that settles with the fresh value — the screens that must paint a write's answer (T67) need to
 *   know *when* the read landed, not merely that it was asked for;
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
  /** Re-runs the loader, keeping the previous data visible (`void`: the answer is in `data`). */
  reload: () => void;
  /**
   * The same re-read, answered: resolves with the fresh value once *that* read has landed, or `null`
   * when it failed or the screen went away. A screen that must paint a write's answer before it stops
   * showing a busy state (T67) awaits this instead of guessing how long a read takes.
   */
  refresh: () => Promise<T | null>;
}

const apiCache = new Map<string, unknown>();

/** Test-only: clear the in-memory answers so suites do not share state. */
export function resetApiCacheForTests(): void {
  apiCache.clear();
}

export function useApi<T>(
  loader: ApiLoader<T>,
  deps: readonly unknown[] = [],
  cacheKey?: string,
): ApiState<T> {
  const cached = cacheKey !== undefined ? (apiCache.get(cacheKey) as T | undefined) : undefined;
  const [data, setData] = useState<T | null>(cached ?? null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(cached === undefined);
  const [generation, setGeneration] = useState(0);

  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  /**
   * `refresh()` callers waiting for *this* generation's answer. One array, drained on every settle:
   * two reads asked in the same tick are both answered by the read that follows them.
   */
  const waiters = useRef<Array<(value: T | null) => void>>([]);
  const settle = useCallback((value: T | null): void => {
    const pending = waiters.current;
    waiters.current = [];
    for (const resolve of pending) resolve(value);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setLoading(true);
    /*
     * A failure from an earlier read is not cleared here: `data` deliberately survives the read,
     * so the caller needs the error to tell a stale value from a fresh answer while a retry runs.
     * The success branch below is the only place that clears it.
     */

    loaderRef.current(controller.signal).then(
      (result) => {
        if (!active) return;
        if (cacheKey !== undefined) apiCache.set(cacheKey, result);
        setData(result);
        setError(null);
        setLoading(false);
        settle(result);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(toApiError(reason));
        setLoading(false);
        settle(null);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [cacheKey, generation, ...deps]);

  // Unmount: a caller still awaiting a read that will never settle gets its answer instead of a
  // promise that outlives the screen.
  useEffect(() => () => settle(null), [settle]);

  const refresh = useCallback(
    () =>
      new Promise<T | null>((resolve) => {
        waiters.current.push(resolve);
        setGeneration((current) => current + 1);
      }),
    [],
  );

  /** `void` on purpose: a plain `reload()` is not a thenable, so `act(() => reload())` cannot await it. */
  const reload = useCallback((): void => {
    void refresh();
  }, [refresh]);

  return { data, error, loading, reload, refresh };
}
