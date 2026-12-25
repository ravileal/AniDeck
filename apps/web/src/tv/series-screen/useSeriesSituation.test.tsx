import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { patchTracking } from '../tvSeriesApi';
import type { TrackingFlags, TvSeriesDetail } from '../tvSeriesApi';
import { useSeriesSituation } from './useSeriesSituation';

/**
 * The monitor toggle's write (spec 69): the toggle changes under the finger, the api confirms or
 * refuses, and a refusal puts the previous flags back with the reason on the alert line. Each
 * transition is measured before, during (pending promise) and after.
 */

vi.mock('../tvSeriesApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tvSeriesApi')>();
  return { ...actual, patchTracking: vi.fn() };
});

const patch = vi.mocked(patchTracking);
const ON: TrackingFlags = { monitored: true, autoDownload: true };
const OFF: TrackingFlags = { monitored: false, autoDownload: false };
const MIXED: TrackingFlags = { monitored: true, autoDownload: false };

const series = (overrides: Partial<TvSeriesDetail> = {}): TvSeriesDetail =>
  ({ ...ON, ...overrides }) as unknown as TvSeriesDetail;

const deferred = <T,>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((...callbacks) => {
    [resolve, reject] = callbacks;
  });
  return { promise, resolve, reject };
};

const start = (initial: TvSeriesDetail | null = series()) => {
  const request = deferred<TrackingFlags>();
  patch.mockReturnValueOnce(request.promise);
  const { result } = renderHook(() => useSeriesSituation(2, initial));
  return { request, result };
};

const startQueued = (initial: TvSeriesDetail | null = series()) => {
  const first = deferred<TrackingFlags>();
  const second = deferred<TrackingFlags>();
  patch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { result } = renderHook(() => useSeriesSituation(2, initial));
  return { first, second, result };
};

const state = (result: { current: ReturnType<typeof useSeriesSituation> }) => ({
  live: result.current.liveTracking,
  ref: result.current.trackingRef.current,
  notice: result.current.notice,
  calls: patch.mock.calls.map((call) => [...call]),
});

afterEach(() => {
  vi.restoreAllMocks();
  patch.mockReset();
});

describe('useSeriesSituation', () => {
  it('paints the season’s own flags until the viewer toggles', () => {
    const { result } = renderHook(() => useSeriesSituation(2, series()));
    expect(state(result)).toEqual({ live: ON, ref: ON, notice: null, calls: [] });
  });

  it('paints the off flags before the season lands', () => {
    const { result } = renderHook(() => useSeriesSituation(2, null));
    expect(state(result)).toEqual({ live: OFF, ref: OFF, notice: null, calls: [] });
  });

  it('on → off: optimistic off while pending, keeps the api answer, no second call', async () => {
    const { request, result } = start();
    expect(state(result)).toEqual({ live: ON, ref: ON, notice: null, calls: [] });
    act(() => result.current.toggleMonitoring());
    expect(state(result)).toEqual({ live: OFF, ref: OFF, notice: null, calls: [[2, OFF]] });
    await act(async () => request.resolve(OFF));
    expect(state(result)).toEqual({ live: OFF, ref: OFF, notice: null, calls: [[2, OFF]] });
  });

  it('off → on: optimistic on while pending, keeps the api answer, no second call', async () => {
    const { request, result } = start(series(OFF));
    expect(state(result)).toEqual({ live: OFF, ref: OFF, notice: null, calls: [] });
    act(() => result.current.toggleMonitoring());
    expect(state(result)).toEqual({ live: ON, ref: ON, notice: null, calls: [[2, ON]] });
    await act(async () => request.resolve(ON));
    expect(state(result)).toEqual({ live: ON, ref: ON, notice: null, calls: [[2, ON]] });
  });

  it('puts the previous flags back and says why when the api refuses', async () => {
    const { request, result } = start();
    act(() => result.current.toggleMonitoring());
    expect(state(result)).toEqual({ live: OFF, ref: OFF, notice: null, calls: [[2, OFF]] });
    await act(async () => request.reject(new Error('api fora do ar')));
    expect(state(result)).toEqual({
      live: ON,
      ref: ON,
      notice: 'Não foi possível mudar a situação: api fora do ar',
      calls: [[2, OFF]],
    });
  });

  it('lets an api answer that differs from the optimistic pair win in the end', async () => {
    const { request, result } = start();
    act(() => result.current.toggleMonitoring());
    expect(state(result)).toEqual({ live: OFF, ref: OFF, notice: null, calls: [[2, OFF]] });
    await act(async () => request.resolve({ monitored: true, autoDownload: false }));
    expect(state(result)).toEqual({
      live: { monitored: true, autoDownload: false },
      ref: { monitored: true, autoDownload: false },
      notice: null,
      calls: [[2, OFF]],
    });
  });
});

describe('useSeriesSituation — overlapping toggles', () => {
  it('ignores an older answer that resolves after the newer one', async () => {
    const { first, second, result } = startQueued();
    act(() => result.current.toggleMonitoring());
    act(() => result.current.toggleMonitoring());
    await act(async () => second.resolve(ON));
    await act(async () => first.resolve(OFF));
    expect(state(result)).toEqual({
      live: ON,
      ref: ON,
      notice: null,
      calls: [
        [2, OFF],
        [2, ON],
      ],
    });
  });

  it('ignores an older refusal that rejects after the newer success', async () => {
    const { first, second, result } = startQueued();
    act(() => result.current.toggleMonitoring());
    act(() => result.current.toggleMonitoring());
    await act(async () => second.resolve(MIXED));
    await act(async () => first.reject(new Error('requisição antiga falhou')));
    expect(state(result)).toEqual({
      live: MIXED,
      ref: MIXED,
      notice: null,
      calls: [
        [2, OFF],
        [2, ON],
      ],
    });
  });

  it('rolls both failed overlapping toggles back to the last confirmed state', async () => {
    const { first, second, result } = startQueued();
    act(() => result.current.toggleMonitoring());
    act(() => result.current.toggleMonitoring());
    await act(async () => first.reject(new Error('falha antiga')));
    await act(async () => second.reject(new Error('falha nova')));
    expect(state(result)).toEqual({
      live: ON,
      ref: ON,
      notice: 'Não foi possível mudar a situação: falha nova',
      calls: [
        [2, OFF],
        [2, ON],
      ],
    });
  });
});

describe('useSeriesSituation — pre-season, legacy pairs and messages', () => {
  it('before the season lands, starts off and toggles the canonical on pair', async () => {
    const { request, result } = start(null);
    expect(state(result)).toEqual({ live: OFF, ref: OFF, notice: null, calls: [] });
    act(() => result.current.toggleMonitoring());
    expect(state(result)).toEqual({ live: ON, ref: ON, notice: null, calls: [[2, ON]] });
    await act(async () => request.resolve(ON));
    expect(state(result)).toEqual({ live: ON, ref: ON, notice: null, calls: [[2, ON]] });
  });

  it('treats a legacy on/off pair as on when toggling', () => {
    patch.mockResolvedValue(OFF);
    const { result } = renderHook(() => useSeriesSituation(2, series({ autoDownload: false })));
    act(() => result.current.toggleMonitoring());
    expect(patch).toHaveBeenLastCalledWith(2, OFF);
  });

  it('treats a legacy off/on pair as off when toggling', () => {
    patch.mockResolvedValue(ON);
    const { result } = renderHook(() =>
      useSeriesSituation(2, series({ monitored: false, autoDownload: true })),
    );
    act(() => result.current.toggleMonitoring());
    expect(patch).toHaveBeenLastCalledWith(2, ON);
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
