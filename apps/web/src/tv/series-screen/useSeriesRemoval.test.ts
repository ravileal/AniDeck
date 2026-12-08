import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { awaitEpisodeAction, confirmEpisodeRemoval } from '../../api/series';
import { REMOVAL_NOTICE_MS } from '../../components/undo';
import type { TvEpisodeRow } from '../episode/row';
import { deleteEpisodeFile, watchEpisode } from '../tvSeriesApi';
import { useSeriesRemoval } from './useSeriesRemoval';

/**
 * The screen's removal (T44/T54/T64/T67/T70): the first OK arms, the second writes, the api's
 * proof and the screen's own read decide whether the card leaves, and only then does the notice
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

/** An api answer whose delivery the test controls, so DURANTE is a real observed state. */
const deferred = <T>(answer: T): { promise: Promise<T>; answer: () => void } => {
  let deliver!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    deliver = resolve;
  });
  return { promise, answer: () => deliver(answer) };
};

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
  const clearMessages = vi.fn();
  const enter = vi.fn();
  const removingRef = { current: null as string | null };
  const noticeKeyRef = { current: null as string | null };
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
      clearMessages,
      subfocusRef: { current: { enter } as never },
      removingRef,
      noticeKeyRef,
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

  it('writes on the second OK, proves it, waits for the read and opens the removal notice', async () => {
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
    expect(screen.result.current.noticeKey).toBe('S01E01');
    expect(screen.result.current.notice.notice?.label).toContain('O título');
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
    expect(screen.result.current.notice.notice).toBeNull();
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
    expect(screen.result.current.notice.notice).toBeNull();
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
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.result.current.removalKey).toBeNull();
  });

  it('re-reads the season when the notice runs out, restoring nothing', async () => {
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

    act(() => vi.advanceTimersByTime(REMOVAL_NOTICE_MS));

    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.reload).toHaveBeenCalledTimes(1);
    expect(downloadAgain).not.toHaveBeenCalled();
  });

  it('opens a notice that offers no press — the sofa undoes nothing (T85)', async () => {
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

    expect(screen.result.current.notice.notice).toMatchObject({
      key: 'S01E01',
      detail: 'Arquivo excluído do disco. O episódio está pronto para baixar de novo.',
    });
    // Nothing in the window can ask the api for the episode again.
    expect('undo' in screen.result.current.notice).toBe(false);
    expect(downloadAgain).not.toHaveBeenCalled();
  });

  it('re-reads the season after a negative proof, leaving no row stuck in removing', async () => {
    remove.mockResolvedValueOnce(undefined);
    const proof = deferred({ removed: false, reason: 'file_still_there' } as const);
    confirm.mockReturnValueOnce(proof.promise as never);
    const screen = setup();

    // ANTES: the first OK arms; nothing is written and no row is busy.
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    expect(remove).not.toHaveBeenCalled();
    expect(screen.result.current.armedDelete).toBe('S01E01');
    expect(screen.result.current.removingDelete).toBeNull();
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.invalidate).not.toHaveBeenCalled();
    expect(screen.setNotice).not.toHaveBeenCalled();

    // DURANTE: the DELETE landed, the proof is pending; the row is busy with no answer painted.
    let writing!: Promise<void>;
    act(() => {
      writing = screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(remove).toHaveBeenCalledWith(7, 1, 1);
    expect(screen.result.current.removingDelete).toBe('S01E01');
    expect(screen.result.current.armedDelete).toBeNull();
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.invalidate).not.toHaveBeenCalled();

    // DEPOIS: the server still reports the file; the screen reads again and says why.
    await act(async () => {
      proof.answer();
      await writing;
    });
    expect(screen.reload).toHaveBeenCalledTimes(1);
    expect(screen.invalidate).toHaveBeenCalledWith(14);
    expect(screen.result.current.removingDelete).toBeNull();
    expect(screen.result.current.removalKey).toBeNull();
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.setNotice).toHaveBeenCalledWith(
      'A remoção não terminou: o servidor ainda reporta o arquivo deste episódio.',
    );
    expect(screen.setPending).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it('re-reads the season when the screen read never answers coherently', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    const answer = deferred({ action: null, reason: 'unanswered', detail: null });
    settle.mockReturnValueOnce(answer.promise as never);
    const screen = setup();

    // ANTES: the first OK arms; nothing is written and no row is busy.
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    expect(remove).not.toHaveBeenCalled();
    expect(screen.result.current.armedDelete).toBe('S01E01');
    expect(screen.result.current.removingDelete).toBeNull();
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.invalidate).not.toHaveBeenCalled();

    // DURANTE: the proof passed and the cached answer was dropped, but no coherent action yet.
    let writing!: Promise<void>;
    act(() => {
      writing = screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(remove).toHaveBeenCalledWith(7, 1, 1);
    expect(screen.invalidate).toHaveBeenCalledWith(14);
    expect(screen.result.current.removingDelete).toBe('S01E01');
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.setNotice).not.toHaveBeenCalled();

    // DEPOIS: the read answered nothing actionable; the season is re-read and the row is free.
    await act(async () => {
      answer.answer();
      await writing;
    });
    expect(screen.reload).toHaveBeenCalledTimes(1);
    expect(screen.invalidate).toHaveBeenCalledWith(14);
    expect(screen.result.current.removingDelete).toBeNull();
    expect(screen.result.current.removalKey).toBeNull();
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.setNotice).toHaveBeenCalledWith(
      'Não foi possível confirmar a remoção: o servidor não respondeu.',
    );
    expect(screen.setPending).not.toHaveBeenCalled();
  });

  it('disarms and records why when the row has no file or no api row', () => {
    const screen = setup();

    // ANTES: a normal row is armed by the first OK; no write, no reason yet.
    act(() => void screen.result.current.deleteRow(row()));
    expect(screen.result.current.armedDelete).toBe('S01E01');
    expect(screen.result.current.removingDelete).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    expect(screen.setPending).not.toHaveBeenCalled();

    // DURANTE: the armed row loses its file before the second OK; the guard must not write.
    act(() => void screen.result.current.deleteRow(row({ hasFile: false })));
    expect(remove).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.result.current.armedDelete).toBeNull();
    expect(screen.result.current.removingDelete).toBeNull();
    expect(screen.setPending).toHaveBeenCalledWith({
      key: 'S01E01',
      phase: 'error',
      message: 'Nada foi excluído: este episódio não tem arquivo no disco.',
    });
    expect(screen.setNotice).not.toHaveBeenCalled();
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.invalidate).not.toHaveBeenCalled();

    // DEPOIS: a row with no api id is refused the same way; no state is left armed or busy.
    act(() => void screen.result.current.deleteRow(row({ key: 'S01E03', episodeId: null })));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.result.current.armedDelete).toBeNull();
    expect(screen.result.current.removingDelete).toBeNull();
    expect(screen.setPending).toHaveBeenCalledWith({
      key: 'S01E03',
      phase: 'error',
      message: 'Nada foi excluído: este episódio não tem arquivo no disco.',
    });
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.invalidate).not.toHaveBeenCalled();
  });

  it('refuses a second DELETE while another row is being removed, without disturbing it', async () => {
    remove.mockResolvedValueOnce(undefined);
    const proof = deferred({ removed: true } as const);
    confirm.mockReturnValueOnce(proof.promise as never);
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: null });
    const screen = setup();

    // ANTES: the first row is armed, nothing written.
    await act(async () => {
      await screen.result.current.deleteRow(row());
    });
    expect(screen.result.current.armedDelete).toBe('S01E01');
    expect(remove).not.toHaveBeenCalled();

    // DURANTE: the first DELETE is in flight; a second OK on another row is refused.
    let writing!: Promise<void>;
    act(() => {
      writing = screen.result.current.deleteRow(row());
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.result.current.removingDelete).toBe('S01E01');
    expect(screen.result.current.armedDelete).toBeNull();
    expect(remove).toHaveBeenCalledTimes(1);

    const other = row({ key: 'S02E03', code: 'S02E03', season: 2, number: 3, episodeId: 55 });
    await act(async () => {
      await screen.result.current.deleteRow(other);
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalledWith(7, 2, 3);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.result.current.removingDelete).toBe('S01E01');
    expect(screen.result.current.armedDelete).toBeNull();
    expect(screen.setPending).toHaveBeenCalledWith({
      key: 'S02E03',
      phase: 'error',
      message: 'Nada foi excluído: já existe uma remoção em andamento.',
    });
    expect(screen.setNotice).not.toHaveBeenCalled();
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.invalidate).not.toHaveBeenCalled();

    // DEPOIS: the first removal finishes; nothing is stuck and no second DELETE was sent.
    await act(async () => {
      proof.answer();
      await writing;
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(screen.result.current.removingDelete).toBeNull();
    expect(screen.result.current.notice.notice?.key).toBe('S01E01');
    expect(screen.setPending).toHaveBeenCalledTimes(1);
  });
});
