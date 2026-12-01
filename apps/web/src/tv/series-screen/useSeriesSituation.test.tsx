import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { patchTracking } from '../tvSeriesApi';
import type { TvSeriesDetail } from '../tvSeriesApi';
import { useSeriesSituation } from './useSeriesSituation';

/**
 * The situation chips' write (S2): the chip changes under the finger, the api confirms or refuses,
 * and a refusal puts the previous flags back with the reason on the alert line.
 */

vi.mock('../tvSeriesApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tvSeriesApi')>();
  return { ...actual, patchTracking: vi.fn() };
});

const patch = vi.mocked(patchTracking);

const series = (overrides: Partial<TvSeriesDetail> = {}): TvSeriesDetail =>
  ({
    monitored: true,
    autoDownload: true,
    ...overrides,
  }) as unknown as TvSeriesDetail;

afterEach(() => {
  vi.restoreAllMocks();
  patch.mockReset();
});

describe('useSeriesSituation', () => {
  it('paints the season’s own flags until the viewer changes one', () => {
    const { result } = renderHook(() => useSeriesSituation(2, series()));
    expect(result.current.liveTracking).toEqual({ monitored: true, autoDownload: true });
  });

  it('paints the neutral flags before the season lands', () => {
    const { result } = renderHook(() => useSeriesSituation(2, null));
    expect(result.current.liveTracking).toEqual({ monitored: false, autoDownload: false });
  });

  it('changes the chip optimistically and keeps the api’s answer', async () => {
    patch.mockResolvedValueOnce({ monitored: true, autoDownload: false });
    const { result } = renderHook(() => useSeriesSituation(2, series()));

    act(() => result.current.applySituation('monitoring'));
    expect(result.current.liveTracking).toEqual({ monitored: true, autoDownload: false });
    expect(patch).toHaveBeenCalledWith(2, { monitored: true, autoDownload: false });

    await waitFor(() =>
      expect(result.current.liveTracking).toEqual({ monitored: true, autoDownload: false }),
    );
  });

  it('puts the previous flags back and says why when the api refuses', async () => {
    patch.mockRejectedValueOnce(new Error('api fora do ar'));
    const { result } = renderHook(() => useSeriesSituation(2, series()));

    act(() => result.current.applySituation('paused'));
    await waitFor(() => expect(result.current.notice).toContain('api fora do ar'));
    expect(result.current.liveTracking).toEqual({ monitored: true, autoDownload: true });
  });

  it('does not write when the situation is already the one on screen', () => {
    const { result } = renderHook(() => useSeriesSituation(2, series()));
    act(() => result.current.applySituation('downloading'));
    expect(patch).not.toHaveBeenCalled();
  });

  it('drops both messages in one commit', () => {
    const { result } = renderHook(() => useSeriesSituation(2, series()));
    act(() => {
      result.current.setNotice('erro');
      result.current.setFlash('download cancelado');
    });
    act(() => result.current.clearMessages());
    expect(result.current.notice).toBeNull();
    expect(result.current.flash).toBeNull();
  });
});
