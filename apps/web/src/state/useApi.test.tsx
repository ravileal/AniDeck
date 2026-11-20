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
});
