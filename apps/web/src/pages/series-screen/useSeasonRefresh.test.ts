import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueueItemDTO } from '../../api/types';
import { queueRowFixture } from '../../../test/seriesFixtures';
import { SEASON_REFRESH_WINDOW_MS } from './seasonStream';
import { useSeasonRefresh } from './useSeasonRefresh';

/**
 * The season read's coalescer: when a frame buys a read, when it waits, and when a read that
 * started after it makes the deferred one unnecessary.
 */

interface Props {
  items: QueueItemDTO[] | null;
  seriesId: number;
  season: number | null;
  refresh: () => Promise<unknown>;
  hold: boolean;
  seasonRead: boolean;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const base = (refresh: () => Promise<unknown>): Props => ({
  items: [],
  seriesId: 7,
  season: 1,
  refresh,
  hold: true,
  seasonRead: false,
});

const frame = (): QueueItemDTO[] => [
  queueRowFixture({ state: 'failed', phase: 'failed', lastError: 'torrent_missing' }),
];

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe('useSeasonRefresh', () => {
  it('drops the deferred read when a season read starts after the frame', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(() => Promise.resolve(null));
    const { rerender } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: base(refresh),
    });

    // The user owns the screen, so the frame only becomes pending — no timer is needed yet.
    await act(async () => {
      rerender({ ...base(refresh), items: frame() });
    });

    // The release and the write's own read land together: that read started after the frame, so it
    // covers it and the zero-delay macro task must find nothing owed.
    await act(async () => {
      rerender({ ...base(refresh), items: frame(), hold: false, seasonRead: true });
    });
    await advance(0);
    await advance(SEASON_REFRESH_WINDOW_MS);

    expect(refresh).not.toHaveBeenCalled();
  });

  it('reads exactly once when no season read covers the deferred frame', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(() => Promise.resolve(null));
    const { rerender } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: base(refresh),
    });

    await act(async () => {
      rerender({ ...base(refresh), items: frame() });
    });

    await act(async () => {
      rerender({ ...base(refresh), items: frame(), hold: false });
    });
    await advance(0);

    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('reads once for ten frames inside one window', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(() => Promise.resolve(null));
    const { rerender } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: { ...base(refresh), hold: false },
    });

    // Ten different frames inside one window are one change, so they must buy one trailing read.
    for (let index = 0; index < 10; index += 1) {
      await act(async () => {
        rerender({
          ...base(refresh),
          hold: false,
          items: [queueRowFixture({ state: 'failed', phase: 'failed', lastError: `e${index}` })],
        });
      });
      await advance(90);
    }

    expect(refresh).not.toHaveBeenCalled();
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('opens a second window for a change after the first one closed', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(() => Promise.resolve(null));
    const { rerender } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: { ...base(refresh), hold: false },
    });

    const change = async (lastError: string): Promise<void> => {
      await act(async () => {
        rerender({
          ...base(refresh),
          hold: false,
          items: [queueRowFixture({ state: 'failed', phase: 'failed', lastError })],
        });
      });
    };

    // A change after the first window closed opens a new one instead of riding the old read.
    await change('first');
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    await change('second');
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(2);

    // Silence after the second read buys nothing more.
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('ignores rows of another series or another season', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(() => Promise.resolve(null));
    const { rerender } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: { ...base(refresh), hold: false },
    });

    // Rows outside the series and season on screen are not news for this screen.
    await act(async () => {
      rerender({
        ...base(refresh),
        hold: false,
        items: [
          queueRowFixture({ seriesId: 8, series: { id: 8, title: 'Outra' }, lastError: 'other' }),
        ],
      });
    });
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).not.toHaveBeenCalled();

    await act(async () => {
      rerender({
        ...base(refresh),
        hold: false,
        items: [queueRowFixture({ season: 2, lastError: 'next-season' })],
      });
    });
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('holds the read while the user owns the screen and reads on the release', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(() => Promise.resolve(null));
    const items = frame();
    const { rerender } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: base(refresh),
    });

    // A frame that arrives while the user owns the screen waits instead of reading behind them.
    await act(async () => {
      rerender({ ...base(refresh), items });
    });
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).not.toHaveBeenCalled();

    // The release reads at once, and only once, so the gesture ends against the newest state.
    await act(async () => {
      rerender({ ...base(refresh), items, hold: false });
    });
    await advance(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('reads again after a frame that lands during a read', async () => {
    vi.useFakeTimers();
    const deferred = (): { promise: Promise<unknown>; resolve: (value: unknown) => void } => {
      let resolve: (value: unknown) => void = () => undefined;
      const promise = new Promise<unknown>((settle) => {
        resolve = (value) => settle(value);
      });
      return { promise, resolve };
    };
    const first = deferred();
    const refresh = vi.fn(() => first.promise);
    const { rerender } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: { ...base(refresh), hold: false },
    });

    await act(async () => {
      rerender({
        ...base(refresh),
        hold: false,
        items: [queueRowFixture({ state: 'failed', phase: 'failed', lastError: 'during' })],
      });
    });
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    // The read is still running, so this frame must wait rather than start a concurrent read.
    await act(async () => {
      rerender({
        ...base(refresh),
        hold: false,
        items: [queueRowFixture({ state: 'failed', phase: 'failed', lastError: 'after' })],
      });
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    // Settling the read lets the frame it missed open its own window: exactly one more read.
    await act(async () => {
      first.resolve(null);
      await first.promise;
    });
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('leaves no timer and no read behind when the page goes away', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(() => Promise.resolve(null));
    const { rerender, unmount } = renderHook((props: Props) => useSeasonRefresh(props), {
      initialProps: { ...base(refresh), hold: false },
    });

    await act(async () => {
      rerender({ ...base(refresh), hold: false, items: frame() });
    });

    // Unmounting must drop the armed window so nothing reads for a screen the user left.
    unmount();
    await advance(SEASON_REFRESH_WINDOW_MS);
    expect(refresh).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
