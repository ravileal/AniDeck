import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemovalWindow } from '../../components/undo';
import { removeTvSeries } from '../tvSeriesApi';
import { useRemoveSeries } from './useRemoveSeries';

/**
 * `Remover da biblioteca` (T44/T54): one press, `deleteFiles=false`, the leave animation before the
 * route changes, and a sentence instead of a route change when the api refuses.
 */

vi.mock('../tvSeriesApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tvSeriesApi')>();
  return { ...actual, removeTvSeries: vi.fn() };
});

const remove = vi.mocked(removeTvSeries);

const setup = (seriesId = 2) => {
  const navigate = vi.fn();
  const setNotice = vi.fn();
  const notice = { close: vi.fn() } as unknown as RemovalWindow;
  const hook = renderHook(() =>
    useRemoveSeries({
      seriesId,
      alive: { current: true },
      navigate,
      notice,
      clearMessages: vi.fn(),
      setNotice,
    }),
  );
  return { ...hook, navigate, setNotice, notice };
};

beforeEach(() => {
  remove.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useRemoveSeries', () => {
  it('deletes nothing but the library row, then leaves for the shelf after the animation', async () => {
    remove.mockResolvedValueOnce(undefined);
    const screen = setup();
    let done: Promise<void> | undefined;
    act(() => {
      done = screen.result.current.removeSeriesNow();
    });
    expect(screen.result.current.removingSeries).toBe(true);
    expect(screen.notice.close).toHaveBeenCalledTimes(1);

    await act(async () => {
      await done;
    });
    expect(remove).toHaveBeenCalledWith(2, { deleteFiles: false });
    expect(screen.navigate).toHaveBeenCalledWith('/tv');
  });

  it('puts the button back and names the reason when the api refuses', async () => {
    remove.mockRejectedValueOnce(new Error('api fora do ar'));
    const screen = setup();
    await act(async () => {
      await screen.result.current.removeSeriesNow();
    });
    expect(screen.result.current.removingSeries).toBe(false);
    await waitFor(() =>
      expect(screen.setNotice).toHaveBeenCalledWith(expect.stringContaining('api fora do ar')),
    );
    expect(screen.navigate).not.toHaveBeenCalled();
  });

  it('refuses a route that names no series, without a request', async () => {
    const screen = setup(Number.NaN);
    await screen.result.current.removeSeriesNow();
    expect(remove).not.toHaveBeenCalled();
    expect(screen.result.current.removingSeries).toBe(false);
  });
});
