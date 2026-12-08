import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { useApi } from './useApi';

/**
 * The hook contract the screens rely on: data arrives, errors are normalised to `ApiError`, reload
 * re-runs the loader, and unmount aborts the in-flight request instead of leaving it dangling.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A read held open by the test, so every phase can be measured before the next one starts. */
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('useApi', () => {
  it('loads data and supports reload', async () => {
    const loader = vi.fn().mockResolvedValueOnce('first').mockResolvedValueOnce('second');

    const { result } = renderHook(() => useApi(loader));
    expect(result.current.loading).toBe(true);

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toBe('first');

    act(() => result.current.reload());

    await waitFor(() => expect(result.current.data).toBe('second'));
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('turns a rejection into ApiError', async () => {
    const loader = vi
      .fn()
      .mockRejectedValue(new ApiError(503, 'service_unavailable', 'fora do ar'));

    const { result } = renderHook(() => useApi(loader));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toMatchObject({ status: 503, code: 'service_unavailable' });
    expect(result.current.data).toBeNull();
  });

  it('aborts the in-flight request on unmount', async () => {
    let received: AbortSignal | undefined;
    const loader = vi.fn((signal: AbortSignal) => {
      received = signal;
      return new Promise<string>(() => undefined);
    });

    const { unmount } = renderHook(() => useApi(loader));
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));

    unmount();

    expect(received?.aborted).toBe(true);
  });

  /**
   * T67: the screens that hold a busy state until the read lands need the *answer*, not just the
   * request. `refresh()` is that promise; `reload()` stays a plain `void` call so nothing that only
   * wants to ask again has to deal with it.
   */
  it('answers refresh with the value of the read it asked for', async () => {
    const loader = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('first')
      .mockResolvedValueOnce('second');

    const { result } = renderHook(() => useApi(loader));
    await waitFor(() => expect(result.current.data).toBe('first'));

    let pending: Promise<string | null> = Promise.resolve(null);
    act(() => {
      pending = result.current.refresh();
    });

    await waitFor(() => expect(result.current.data).toBe('second'));
    await expect(pending).resolves.toBe('second');
  });

  it('answers refresh with null when that read fails', async () => {
    const loader = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('first')
      .mockRejectedValueOnce(new ApiError(503, 'service_unavailable', 'fora do ar'));

    const { result } = renderHook(() => useApi(loader));
    await waitFor(() => expect(result.current.data).toBe('first'));

    let pending: Promise<string | null> = Promise.resolve('first');
    act(() => {
      pending = result.current.refresh();
    });

    await waitFor(() => expect(result.current.error).toMatchObject({ status: 503 }));
    await expect(pending).resolves.toBeNull();
  });

  it('replaces stale data on a new refresh after a failed one, keeping the failure visible', async () => {
    const reads = [deferred<string>(), deferred<string>(), deferred<string>()];
    let count = 0;
    const loader = vi.fn<(signal: AbortSignal) => Promise<string>>(() => {
      count += 1;
      return reads[count - 1]!.promise;
    });

    const { result } = renderHook(() => useApi(loader));

    // ANTES — the first read is in flight: no data, no failure, nothing to present as success.
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeNull();

    await act(async () => {
      reads[0]!.resolve('downloading');
      await reads[0]!.promise;
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBe('downloading');
    expect(result.current.error).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);

    let failed: Promise<string | null> = Promise.resolve('unset');
    act(() => {
      failed = result.current.refresh();
    });
    // DURANTE the read that will fail: the previous value stays on screen (no flicker), and no
    // failure has been reported yet.
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBe('downloading');
    expect(result.current.error).toBeNull();

    await act(async () => {
      reads[1]!.reject(new ApiError(503, 'service_unavailable', 'fora do ar'));
      await failed;
    });
    // AFTER the failed read: the old value stays visible, but the failure is observable.
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBe('downloading');
    expect(result.current.error).toMatchObject({ status: 503, code: 'service_unavailable' });
    await expect(failed).resolves.toBeNull();

    let retried: Promise<string | null> = Promise.resolve('unset');
    act(() => {
      retried = result.current.refresh();
    });
    // DURING the explicit retry: no flicker, and the failure that motivated it stays visible.
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBe('downloading');
    expect(result.current.error).toMatchObject({ status: 503, code: 'service_unavailable' });

    await act(async () => {
      reads[2]!.resolve('imported');
      await retried;
    });
    // AFTER the retry: it replaces the data and clears the error; no old value remains as success.
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBe('imported');
    expect(result.current.error).toBeNull();
    await expect(retried).resolves.toBe('imported');
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
