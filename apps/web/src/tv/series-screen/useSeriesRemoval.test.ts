import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { awaitEpisodeAction, confirmEpisodeRemoval } from '../../api/series';
import { UNDO_WINDOW_MS } from '../../components/undo';
import type { TvEpisodeRow } from '../episode/row';
import { deleteEpisodeFile, watchEpisode } from '../tvSeriesApi';
import { useSeriesRemoval } from './useSeriesRemoval';

/**
 * The screen's removal (T44/T54/T64/T67/T70): the first OK arms, the second writes, the api's
 * proof and the screen's own read decide whether the card leaves, and only then does the undo
 * window open. A refusal at any step keeps the card and says why.
 */

vi.mock('../tvSeriesApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tvSeriesApi')>();
  return { ...actual, deleteEpisodeFile: vi.fn(), watchEpisode: vi.fn() };
});

vi.mock('../../api/series', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/series')>();
  return { ...actual, confirmEpisodeRemoval: vi.fn(), awaitEpisodeAction: vi.fn() };
});

const remove = vi.mocked(deleteEpisodeFile);
const confirm = vi.mocked(confirmEpisodeRemoval);
const settle = vi.mocked(awaitEpisodeAction);
const downloadAgain = vi.mocked(watchEpisode);

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: 'S01E01',
    code: 'S01E01',
    title: 'O título',
    season: 1,
    number: 1,
    episodeId: 14,
    hasFile: true,
    ...overrides,
  }) as unknown as TvEpisodeRow;

const setup = () => {
  const reload = vi.fn();
  const refreshDetail = vi.fn().mockResolvedValue(null);
  const invalidate = vi.fn();
  const stopPolling = vi.fn();
  const setPending = vi.fn();
  const setNotice = vi.fn();
  const setFlash = vi.fn();
  const clearMessages = vi.fn();
  const enter = vi.fn();
  const removingRef = { current: null as string | null };
  const undoKeyRef = { current: null as string | null };
  const hook = renderHook(() =>
    useSeriesRemoval({
      seriesId: 7,
      alive: { current: true },
      navigate: vi.fn(),
      reload,
      refreshDetail,
      invalidate,
      playbackOf: () => null,
      stopPolling,
      setPending,
      setNotice,
      setFlash,
      clearMessages,
      subfocusRef: { current: { enter } as never },
      removingRef,
      undoKeyRef,
    }),
  );
  return {
    ...hook,
    reload,
    refreshDetail,
    invalidate,
    setPending,
    setNotice,
    clearMessages,
    enter,
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  remove.mockReset();
  confirm.mockReset();
  settle.mockReset();
  downloadAgain.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSeriesRemoval', () => {
  it('arms on the first OK, writing nothing and entering the trash corner', () => {
    const screen = setup();

    act(() => void screen.result.current.deleteRow(row()));

    expect(remove).not.toHaveBeenCalled();
    expect(screen.result.current.armedDelete).toBe('S01E01');
    expect(screen.enter).toHaveBeenCalledWith('S01E01', 'delete');
    expect(screen.clearMessages).toHaveBeenCalledTimes(1);
  });

  it('arms nothing for a row already leaving, with no api row or with no file', () => {
    const screen = setup();

    act(() => void screen.result.current.deleteRow(row({ hasFile: false })));
    act(() => void screen.result.current.deleteRow(row({ episodeId: null })));

    expect(screen.result.current.armedDelete).toBeNull();
    expect(screen.enter).not.toHaveBeenCalled();
  });

  it('writes on the second OK, proves it, waits for the read and opens the undo window', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: null });
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });

    expect(remove).toHaveBeenCalledWith(7, 1, 1);
    expect(confirm).toHaveBeenCalledWith({
      seriesId: 7,
      season: 1,
      number: 1,
      episodeId: 14,
    });
    expect(settle).toHaveBeenCalledWith(screen.refreshDetail, {
      season: 1,
      number: 1,
      playbackFor: expect.any(Function),
    });
    expect(screen.invalidate).toHaveBeenCalledWith(14);
    expect(screen.result.current.removalKey).toBe('S01E01');
    expect(screen.result.current.undoKey).toBe('S01E01');
    expect(screen.result.current.undo.notice?.label).toContain('O título');
    expect(screen.result.current.armedDelete).toBeNull();
  });

  it('keeps the card and names the api when the delete itself fails', async () => {
    remove.mockRejectedValueOnce(new Error('sem permissão'));
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });

    expect(screen.setPending).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'error',
        message: expect.stringContaining('sem permissão'),
      }),
    );
    expect(screen.result.current.undo.notice).toBeNull();
    expect(screen.result.current.removalKey).toBeNull();
  });

  it('does not open the window when the proof says the file is still there', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: false, reason: 'file_still_there' });
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });

    expect(settle).not.toHaveBeenCalled();
    expect(screen.setNotice).toHaveBeenCalledTimes(1);
    expect(screen.result.current.undo.notice).toBeNull();
  });

  it('does not open the window when the screen read never answers coherently', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: null, reason: 'unanswered', detail: null });
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });

    expect(screen.setNotice).toHaveBeenCalledTimes(1);
    expect(screen.result.current.undo.notice).toBeNull();
    expect(screen.result.current.removalKey).toBeNull();
  });

  it('re-reads the season when the undo window runs out, restoring nothing', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: null });
    const screen = setup();
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });

    act(() => vi.advanceTimersByTime(UNDO_WINDOW_MS));

    expect(screen.result.current.undo.notice).toBeNull();
    expect(screen.reload).toHaveBeenCalledTimes(1);
    expect(downloadAgain).not.toHaveBeenCalled();
  });

  it('undoes by downloading the episode again before the window closes', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: null });
    downloadAgain.mockResolvedValueOnce({} as never);
    const screen = setup();
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });

    await act(async () => {
      screen.result.current.undo.undo();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(downloadAgain).toHaveBeenCalledWith(7, 1, 1);
    expect(screen.refreshDetail).toHaveBeenCalledTimes(1);
    expect(screen.result.current.undo.notice).toBeNull();
  });
});
