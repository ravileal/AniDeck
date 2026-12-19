import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { TvEpisodeRow } from '../episode/row';
import {
  cancelDownload,
  cancelDownloadEpisode,
  deleteEpisodeFile,
  watchEpisode,
} from '../tvSeriesApi';
import { useEpisodeActions } from './useEpisodeActions';

/**
 * The writes a still can start (T38, T40 §5, T53, T67/T68, T83 §1): each answers the row that
 * asked, re-reads when the write changed what the row paints, and refuses to touch a row the
 * removal or the undo window owns.
 */

const spies = vi.hoisted(() => ({
  openPlayer: vi.fn(),
  startWatch: vi.fn(),
  stopPolling: vi.fn(),
  beginWait: vi.fn(),
  onFailure: vi.fn(),
}));

vi.mock('../tvSeriesApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tvSeriesApi')>();
  return {
    ...actual,
    watchEpisode: vi.fn(),
    cancelDownload: vi.fn(),
    cancelDownloadEpisode: vi.fn(),
    deleteEpisodeFile: vi.fn(),
  };
});

vi.mock('./useOpenPlayer', () => ({ useOpenPlayer: () => spies.openPlayer }));
vi.mock('./useStartWatch', () => ({ useStartWatch: () => spies.startWatch }));
vi.mock('../episode/useWatchWait', () => ({
  useWatchWait: (options: { onFailure: unknown }) => {
    spies.onFailure = options.onFailure as typeof spies.onFailure;
    return { stop: spies.stopPolling, begin: spies.beginWait };
  },
}));

const watch = vi.mocked(watchEpisode);
const cancel = vi.mocked(cancelDownload);
const cancelEpisode = vi.mocked(cancelDownloadEpisode);
const deleteFile = vi.mocked(deleteEpisodeFile);

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: 'S01E01',
    season: 1,
    number: 1,
    episodeId: 14,
    cancelItemId: null,
    card: { kind: 'missing' },
    answer: null,
    ...overrides,
  }) as unknown as TvEpisodeRow;

const setup = (series: unknown = null) => {
  const setPending = vi.fn();
  const setFlash = vi.fn();
  const invalidate = vi.fn();
  const reverify = vi.fn().mockResolvedValue(undefined);
  const reload = vi.fn();
  const refreshDetail = vi.fn().mockResolvedValue(null);
  const playbackOf = vi.fn().mockReturnValue(null);
  const answerCancel = vi.fn();
  const isConfirming = vi.fn(() => false);
  const removingRef = { current: null as string | null };
  const noticeKeyRef = { current: null as string | null };
  const hook = renderHook(() =>
    useEpisodeActions({
      seriesId: 7,
      alive: { current: true },
      navigate: vi.fn(),
      series: series as never,
      subfocusRef: { current: { answerCancel, isConfirming } as never },
      removingRef,
      noticeKeyRef,
      invalidate,
      reverify,
      reload,
      refreshDetail,
      playbackOf,
      setFlash,
      setPending,
    }),
  );
  return {
    ...hook,
    setPending,
    setFlash,
    invalidate,
    reverify,
    reload,
    refreshDetail,
    playbackOf,
    answerCancel,
    isConfirming,
    removingRef,
    noticeKeyRef,
  };
};

/**
 * Spec 35: a `Baixar` whose POST and whose paint read are both held, so a test can look at the
 * start line before each half answers. `accept` resolves the write, `paint` answers the read.
 */
const heldDownload = (screen: ReturnType<typeof setup>) => {
  let answerPost!: () => void;
  let answerRead!: (value: unknown) => void;
  watch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answerPost = () => resolve({ status: 202 });
      }) as never,
  );
  screen.refreshDetail.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answerRead = resolve;
      }),
  );
  let writing!: Promise<void>;
  act(() => {
    writing = screen.result.current.downloadOnly(row());
  });
  return {
    accept: (): void => answerPost(),
    paint: (value: unknown): void => answerRead(value),
    settle: (): Promise<void> => writing,
  };
};

beforeEach(() => {
  watch.mockReset();
  cancel.mockReset();
  cancelEpisode.mockReset();
  deleteFile.mockReset();
  spies.openPlayer.mockReset();
  spies.startWatch.mockReset();
  spies.stopPolling.mockReset();
  spies.beginWait.mockReset();
});

describe('useEpisodeActions', () => {
  it('queues the episode, keeps the start line until the season read lands (spec 35)', async () => {
    const screen = setup();
    const held = heldDownload(screen);
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(1));

    // ANTES: the POST is on the wire; no read asked yet, and the line is the click's.
    expect(screen.refreshDetail).not.toHaveBeenCalled();
    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: 'S01E01', phase: 'queuing', action: 'download' }),
    );
    expect(screen.setPending).not.toHaveBeenCalledWith(null);

    // DURANTE: the POST was accepted, so the read that paints the queue row is what runs now.
    // The 202 alone is not the row: the line stays until that read answers.
    act(() => held.accept());
    await waitFor(() => expect(screen.refreshDetail).toHaveBeenCalledTimes(1));
    expect([watch.mock.calls[0], screen.invalidate.mock.calls[0]]).toEqual([[7, 1, 1], [14]]);
    expect(screen.setPending).not.toHaveBeenCalledWith(null);

    // DEPOIS: the read painted the row; the line ends, and only then.
    await act(async () => {
      held.paint({ episodes: [] });
      await held.settle();
    });
    expect(screen.setPending).toHaveBeenLastCalledWith(null);
  });

  it('names the reason on the row when the queue write fails', async () => {
    watch.mockRejectedValueOnce(new Error('api fora'));
    const screen = setup();

    await act(async () => {
      await screen.result.current.downloadOnly(row());
    });

    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: 'S01E01', phase: 'error' }),
    );
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.invalidate).not.toHaveBeenCalled();
  });

  it('writes nothing for a row with no api identity', async () => {
    const screen = setup();

    await act(async () => {
      await screen.result.current.downloadOnly(row({ episodeId: null }));
    });

    expect(watch).not.toHaveBeenCalled();
    expect(screen.setPending).not.toHaveBeenCalled();
  });

  it('does not activate or download while cancel is confirming (A1)', async () => {
    const screen = setup();
    screen.isConfirming.mockReturnValue(true);
    act(() => screen.result.current.activateRow(row({ card: { kind: 'missing' } })));
    await act(async () => {
      await screen.result.current.downloadOnly(row());
    });
    expect(spies.openPlayer).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
  });

  it('refuses to write over a removal or an open undo window', async () => {
    const screen = setup();
    screen.removingRef.current = 'S01E01';
    await act(async () => {
      await screen.result.current.downloadOnly(row());
      await screen.result.current.cancelRow(row({ cancelItemId: 'queue-1' }));
    });

    screen.removingRef.current = null;
    screen.noticeKeyRef.current = 'S01E01';
    await act(async () => {
      await screen.result.current.downloadOnly(row());
    });

    expect(watch).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.setPending).not.toHaveBeenCalled();
  });

  it('cancels the download and leaves the cancel question answered', async () => {
    cancel.mockResolvedValueOnce('cancelled');
    const screen = setup();
    screen.refreshDetail.mockResolvedValueOnce({
      episodes: [{ season: 1, number: 1, hasFile: false, progress: null }],
    } as never);

    await act(async () => {
      await screen.result.current.cancelRow(row({ cancelItemId: 'queue-1' }));
    });

    expect(cancel).toHaveBeenCalledWith('queue-1');
    expect(screen.setPending).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'S01E01',
        phase: 'queuing',
        action: 'cancel',
        message: 'Cancelando…',
      }),
    );
    expect(screen.answerCancel).toHaveBeenCalledTimes(1);
    expect(screen.setFlash).toHaveBeenCalledWith('Download cancelado');
    expect(screen.invalidate).toHaveBeenCalledWith(14);
    expect(screen.reload).toHaveBeenCalledTimes(1);
  });

  it('spec 51: a covering item with more than one episode cancels only this episode', async () => {
    cancelEpisode.mockResolvedValueOnce('downloading');
    const screen = setup({
      episodes: [
        {
          season: 1,
          number: 11,
          pack: { position: 1, total: 2 },
          download: { queueItemId: 'queue-1' },
        },
      ],
    });
    screen.refreshDetail.mockResolvedValueOnce({
      episodes: [{ season: 1, number: 11, hasFile: false, progress: null }],
    } as never);

    await act(async () => {
      await screen.result.current.cancelRow(
        row({ key: 'S01E11', cancelItemId: 'queue-1', number: 11 }),
      );
    });

    // Positive: the per-episode verb with this episode's number. Negative: never the whole item.
    expect(cancelEpisode).toHaveBeenCalledWith('queue-1', 11);
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.setFlash).toHaveBeenCalledWith('Download cancelado');
    expect(screen.reload).toHaveBeenCalledTimes(1);
  });

  it('spec 51: a single-episode covering item keeps the whole-item cancel', async () => {
    cancel.mockResolvedValueOnce('cancelled');
    const screen = setup({
      episodes: [
        {
          season: 1,
          number: 11,
          pack: null,
          download: { queueItemId: 'queue-1' },
        },
      ],
    });
    screen.refreshDetail.mockResolvedValueOnce({
      episodes: [{ season: 1, number: 11, hasFile: false, progress: null }],
    } as never);

    await act(async () => {
      await screen.result.current.cancelRow(
        row({ key: 'S01E11', cancelItemId: 'queue-1', number: 11 }),
      );
    });

    expect(cancel).toHaveBeenCalledWith('queue-1');
    expect(cancelEpisode).not.toHaveBeenCalled();
    expect(screen.setFlash).toHaveBeenCalledWith('Download cancelado');
  });

  it('keeps cancel pending blocked until the season read settles', async () => {
    cancel.mockResolvedValueOnce('cancelled');
    const screen = setup();
    let settleRead!: (value: unknown) => void;
    screen.refreshDetail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleRead = resolve;
        }),
    );

    let done = false;
    await act(async () => {
      const p = screen.result.current.cancelRow(row({ cancelItemId: 'queue-1' }));
      void p.then(() => {
        done = true;
      });
    });

    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: 'S01E01',
        phase: 'queuing',
        action: 'cancel',
        message: 'Cancelando…',
      }),
    );
    expect(done).toBe(false);

    await act(async () => {
      settleRead({ episodes: [{ season: 1, number: 1, hasFile: false, progress: null }] });
    });

    expect(screen.setFlash).toHaveBeenCalledWith('Download cancelado');
    expect(screen.setPending).toHaveBeenLastCalledWith(null);
  });

  it('keeps the row and names a failed cancel', async () => {
    cancel.mockRejectedValueOnce(new Error('já terminou'));
    const screen = setup();

    await act(async () => {
      await screen.result.current.cancelRow(row({ cancelItemId: 'queue-1' }));
    });

    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'error', message: expect.stringContaining('já terminou') }),
    );
    expect(screen.reload).not.toHaveBeenCalled();
    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('when cancel loses the race (not_cancellable), deletes the finished file and reloads without error', async () => {
    cancel.mockRejectedValueOnce(new ApiError(409, 'not_cancellable', 'Item is not cancellable'));
    deleteFile.mockResolvedValueOnce(undefined);
    const screen = setup();
    screen.refreshDetail.mockResolvedValueOnce({
      episodes: [{ season: 2, number: 7, hasFile: false, progress: null }],
    } as never);

    await act(async () => {
      await screen.result.current.cancelRow(
        row({ cancelItemId: 'queue-1', season: 2, number: 7, episodeId: 99 }),
      );
    });

    expect(cancel).toHaveBeenCalledWith('queue-1');
    expect(deleteFile).toHaveBeenCalledWith(7, 2, 7);
    expect(screen.invalidate).toHaveBeenCalledWith(99);
    expect(screen.reload).toHaveBeenCalledTimes(1);
    expect(screen.setPending).toHaveBeenLastCalledWith(null);
    expect(screen.setFlash).toHaveBeenCalledWith('Download cancelado');
    expect(screen.setPending).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'error', action: 'cancel' }),
    );
  });

  it('spec 58: retry of a refused/unverified file re-verifies playback with a visible wait', async () => {
    let settle!: () => void;
    const held = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const screen = setup();
    screen.reverify.mockReturnValueOnce(held);

    // ANTES: neutro/falho com arquivo, sem play; o retry dispara a re-verificação.
    act(() =>
      screen.result.current.retryRow(
        row({
          hasFile: true,
          card: { kind: 'failed', reason: 'player_refused', retryable: false },
        }),
      ),
    );
    expect(screen.reverify).toHaveBeenCalledWith(14);
    expect(screen.setPending).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'S01E01', phase: 'waiting', action: 'watch' }),
    );
    expect(spies.startWatch).not.toHaveBeenCalled();

    // DURANTE: a verificação em voo não abre play nem limpa a linha antes de responder.
    expect(screen.setPending).not.toHaveBeenCalledWith(null);
    await act(async () => {
      settle();
      await held;
    });
    // DEPOIS: a linha de espera fecha; a UI pinta o verdict que o refresh trouxe.
    expect(screen.setPending).toHaveBeenLastCalledWith(null);

    // Um retry duplicado em voo não gera segunda verificação.
    const again = setup();
    again.reverify.mockReturnValueOnce(new Promise<void>(() => {}));
    act(() => {
      const target = row({
        hasFile: true,
        card: { kind: 'unanswered' },
      });
      again.result.current.retryRow(target);
      again.result.current.retryRow(target);
    });
    expect(again.reverify).toHaveBeenCalledTimes(1);

    const leaving = setup();
    leaving.removingRef.current = 'S01E01';
    act(() =>
      leaving.result.current.retryRow(row({ hasFile: true, card: { kind: 'unanswered' } })),
    );
    expect(leaving.reverify).not.toHaveBeenCalled();
  });

  it('retries a failed download through the download path, not the player (B1)', async () => {
    watch.mockResolvedValueOnce({ status: 202 } as never);
    const screen = setup();
    const failed = row({
      card: { kind: 'failed', reason: 'download_failed', retryable: true },
      canWatchNow: true,
    });

    await act(async () => {
      screen.result.current.retryRow(failed);
    });

    expect(watch).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledWith(7, 1, 1);
    expect(spies.startWatch).not.toHaveBeenCalled();
    expect(screen.setPending).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'S01E01', phase: 'queuing', action: 'download' }),
    );
  });

  it('opens the player only through a playable answer; neutral/unverified retries instead', () => {
    const screen = setup();

    // Spec 58: downloaded (ready + enabled) is the play state.
    act(() =>
      screen.result.current.activateRow(row({ card: { kind: 'downloaded' }, answer: {} as never })),
    );
    expect(spies.openPlayer).toHaveBeenCalledTimes(1);
    expect(spies.startWatch).not.toHaveBeenCalled();

    // unanswered is neutral: its OK re-verifies playback, never starts a watch/download.
    act(() =>
      screen.result.current.activateRow(row({ card: { kind: 'unanswered' }, answer: {} as never })),
    );
    expect(spies.openPlayer).toHaveBeenCalledTimes(1);
    expect(screen.reverify).toHaveBeenCalledWith(14);
    expect(spies.startWatch).not.toHaveBeenCalled();

    act(() => screen.result.current.activateRow(row({ card: { kind: 'missing' } })));
    expect(spies.startWatch).toHaveBeenCalledTimes(1);
  });
});

/**
 * Spec 35: the start line outlives the POST and ends on the read that paints the queue row. These
 * tests pin the ending: it clears on that answer (even a failed one) and never over a cancellation
 * that took the line while the read was on the wire.
 */
describe('useEpisodeActions — the download start line (spec 35)', () => {
  it('ends the line when the read that should paint the queue fails, without an endless wait', async () => {
    watch.mockResolvedValueOnce({ status: 202 } as never);
    const screen = setup();

    await act(async () => {
      // `refreshDetail` defaults to an unanswered read (`null`): the app did not paint the queue.
      await screen.result.current.downloadOnly(row());
    });

    expect(screen.refreshDetail).toHaveBeenCalledTimes(1);
    // DEPOIS: no line is better than a line nobody will ever take down; the season's own error
    // banner is what speaks for a failed read, so no download error line is written either.
    expect(screen.setPending).toHaveBeenLastCalledWith(null);
    expect(screen.setPending).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'error' }));
  });

  it('never lets the awaited read clear a cancellation that took the line (A5)', async () => {
    cancel.mockRejectedValueOnce(new Error('já terminou'));
    const screen = setup();
    const held = heldDownload(screen);
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
    act(() => held.accept());
    await waitFor(() => expect(screen.refreshDetail).toHaveBeenCalledTimes(1));

    // DURANTE: the cancel took the row while the paint read was still on the wire.
    await act(async () => {
      await screen.result.current.cancelRow(row({ cancelItemId: 'queue-1' }));
    });
    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'cancel', phase: 'error' }),
    );
    const writes = screen.setPending.mock.calls.length;

    // DEPOIS: the old read lands; the stale continuation writes nothing over the cancel.
    await act(async () => {
      held.paint({ episodes: [] });
      await held.settle();
    });
    expect({
      writes: screen.setPending.mock.calls.length,
      cleared: screen.setPending.mock.calls.some(([state]) => state === null),
    }).toEqual({ writes, cleared: false });
  });
});

describe('useEpisodeActions — A1/A5 guards and the wait failure shape', () => {
  it('A1/A5: a cancel that took the row also blocks the open of an answer already granted', () => {
    const screen = setup();

    const playable = row({ card: { kind: 'downloaded' }, answer: {} as never });

    // ANTES: idle row with a granted answer — the OK opens it and no watch request is sent.
    act(() => screen.result.current.activateRow(playable));
    expect({
      opened: spies.openPlayer.mock.calls.length,
      watch: spies.startWatch.mock.calls.length,
    }).toEqual({ opened: 1, watch: 0 });

    // DURANTE: the cancel is confirming — the guard is consulted and the player stays shut.
    screen.isConfirming.mockReturnValue(true);
    act(() => screen.result.current.activateRow(playable));
    expect(screen.isConfirming).toHaveBeenCalledWith('S01E01');
    expect({
      guard: screen.isConfirming.mock.results.map((result) => result.value),
      opened: spies.openPlayer.mock.calls.length,
      watch: spies.startWatch.mock.calls.length,
    }).toEqual({ guard: [false, false, true], opened: 1, watch: 0 });

    // DEPOIS: the confirmation ended; the row answers again, without becoming a watch write.
    screen.isConfirming.mockReturnValue(false);
    act(() => screen.result.current.activateRow(playable));
    expect(spies.openPlayer).toHaveBeenCalledTimes(2);
    expect(screen.setPending).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'watch' }),
    );
  });

  it('A5: a download answer landing after cancel took the row writes nothing over the cancel line', async () => {
    let answerPost!: () => void;
    watch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerPost = () => resolve({ status: 202 });
        }) as never,
    );
    cancel.mockRejectedValueOnce(new Error('já terminou'));
    const screen = setup();

    // ANTES: the download owns the row, its POST is in flight; no error and no clear.
    let writing!: Promise<void>;
    act(() => {
      writing = screen.result.current.downloadOnly(row());
    });
    expect(screen.setPending.mock.calls).toEqual([
      [expect.objectContaining({ phase: 'queuing', action: 'download' })],
    ]);

    // DURANTE: cancel bumps the token and fails; the download has not answered yet.
    await act(async () => {
      await screen.result.current.cancelRow(row({ cancelItemId: 'queue-1' }));
    });
    expect(screen.setPending.mock.calls).toEqual([
      [expect.objectContaining({ phase: 'queuing', action: 'download' })],
      [expect.objectContaining({ phase: 'queuing', action: 'cancel' })],
      [expect.objectContaining({ phase: 'error', action: 'cancel' })],
    ]);

    // DEPOIS: the old POST lands; the stale continuation adds no write and clears no line.
    await act(async () => {
      answerPost();
      await writing;
    });
    expect({
      writes: screen.setPending.mock.calls.length,
      cleared: screen.setPending.mock.calls.some(([state]) => state === null),
    }).toEqual({ writes: 3, cleared: false });
  });

  it('the wait failure writes the same pending shape as the POST failure, with detail', () => {
    const screen = setup();

    // ANTES: the row has no line at all.
    expect(screen.setPending.mock.calls).toEqual([]);
    expect(screen.setPending).not.toHaveBeenCalled();

    // DURANTE: the wait ends in failure; the sentence survives and gains a detail.
    act(() => spies.onFailure('S01E01', 'o download não avançou por 2 minutos'));
    expect(screen.setPending).toHaveBeenLastCalledWith({
      key: 'S01E01',
      phase: 'error',
      action: 'watch',
      message: 'o download não avançou por 2 minutos',
      detail: expect.any(String),
    });
    expect(screen.setPending).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'error', detail: undefined }),
    );

    // DEPOIS: exactly one error line, never a queuing one.
    expect(screen.setPending).toHaveBeenCalledTimes(1);
    expect(screen.setPending).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'queuing' }),
    );
  });
});
