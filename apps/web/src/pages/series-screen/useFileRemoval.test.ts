import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  awaitEpisodeAction,
  confirmEpisodeRemoval,
  deleteEpisodeFile,
  downloadEpisode,
} from '../../api/series';
import { episodeFixture, seriesFixture } from '../../../test/seriesFixtures';
import { REMOVAL_NOTICE_MS } from '../../components/undo';
import { useFileRemoval } from './useFileRemoval';

/**
 * `Excluir` on a row's file (T44/T64/T67) and the notice that follows it: the second click writes,
 * the api's proof decides, the screen's own read closes the busy state, and only a confirmed
 * removal opens the notice. Each refusal keeps the row where it is and says why.
 *
 * T85: the notice **offers nothing**. There is no undo in it, so no download is requested from it —
 * the deleted file does not come back, and `downloadEpisode` is only reachable by the row's own verb.
 */

vi.mock('../../api/series', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/series')>();
  return {
    ...actual,
    deleteEpisodeFile: vi.fn(),
    confirmEpisodeRemoval: vi.fn(),
    awaitEpisodeAction: vi.fn(),
    downloadEpisode: vi.fn(),
  };
});

const remove = vi.mocked(deleteEpisodeFile);
const confirm = vi.mocked(confirmEpisodeRemoval);
const settle = vi.mocked(awaitEpisodeAction);
const downloadAgain = vi.mocked(downloadEpisode);

const series = () =>
  seriesFixture({ season: 1, format: 'TV', episodes: [episodeFixture({ number: 1 })] });
const row = () => episodeFixture({ id: 101, season: 1, number: 1, hasFile: true });

const setup = (detail: ReturnType<typeof series> | null = series()) => {
  const setSeries = vi.fn();
  const reload = vi.fn();
  const refresh = vi.fn().mockResolvedValue(detail);
  const toast = { showToast: vi.fn(), dismissToast: vi.fn() };
  const disarm = vi.fn();
  const begin = vi.fn();
  const end = vi.fn();
  const hook = renderHook(() =>
    useFileRemoval({
      series: detail,
      setSeries,
      reload,
      refresh,
      toast,
      disarm,
      begin,
      end,
    }),
  );
  return { ...hook, detail, setSeries, reload, refresh, toast, disarm, begin, end };
};

beforeEach(() => {
  remove.mockReset();
  confirm.mockReset();
  settle.mockReset();
  downloadAgain.mockReset();
});

describe('useFileRemoval', () => {
  it('writes, proves, paints the answered read and opens the undo window', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    const painted = series();
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: painted });
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    expect(remove).toHaveBeenCalledWith(7, 1, 1);
    expect(confirm).toHaveBeenCalledWith({
      seriesId: 7,
      season: 1,
      number: 1,
      episodeId: 101,
    });
    expect(screen.setSeries).toHaveBeenCalledWith(painted);
    expect(screen.result.current.removingKey).toBeNull();
    expect(screen.result.current.notice.notice?.key).toBe('1:1');
    expect(screen.disarm).toHaveBeenCalledTimes(1);
    expect(screen.begin).toHaveBeenCalledWith(row());
    expect(screen.end).toHaveBeenCalledTimes(1);
  });

  it('keeps the row and names the api on a failed delete, with no undo', async () => {
    remove.mockRejectedValueOnce(new Error('disco offline'));
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    expect(screen.toast.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Não foi possível excluir o arquivo', tone: 'danger' }),
    );
    expect(screen.toast.showToast.mock.calls[0]?.[0].description).toContain('disco offline');
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.result.current.removingKey).toBeNull();
    expect(screen.end).toHaveBeenCalledTimes(1);
  });

  it('does not open the window when the proof says the file is still there', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: false, reason: 'file_still_there' });
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    expect(settle).not.toHaveBeenCalled();
    expect(screen.toast.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'danger' }),
    );
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.setSeries).not.toHaveBeenCalled();
  });

  it('does not open the window when the read never answers coherently', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: null, reason: 'unanswered', detail: null });
    const screen = setup();

    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    expect(screen.toast.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'danger' }),
    );
    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.setSeries).not.toHaveBeenCalled();
    expect(screen.result.current.removingKey).toBeNull();
  });

  it('writes nothing without a series', async () => {
    const screen = setup(null as never);

    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    expect(remove).not.toHaveBeenCalled();
    expect(screen.result.current.notice.notice).toBeNull();
  });

  it('opens a notice that only says what left — no undo, no second download', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: series() });
    const screen = setup();
    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    expect(screen.result.current.notice.notice).toMatchObject({
      key: '1:1',
      detail: 'Arquivo excluído do disco. O episódio está pronto para baixar de novo.',
    });
    // Nothing in the notice can ask for the episode again (T85).
    expect('undo' in screen.result.current.notice).toBe(false);
    expect(downloadAgain).not.toHaveBeenCalled();
  });

  it('closes the notice by itself and re-reads the season', async () => {
    vi.useFakeTimers();
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: series() });
    const screen = setup();
    await act(async () => {
      await screen.result.current.deleteFile(row());
    });
    expect(screen.result.current.notice.notice).toMatchObject({ key: '1:1' });

    act(() => vi.advanceTimersByTime(REMOVAL_NOTICE_MS));

    expect(screen.result.current.notice.notice).toBeNull();
    expect(screen.reload).toHaveBeenCalled();
  });
});
