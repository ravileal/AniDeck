import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  awaitEpisodeAction,
  confirmEpisodeRemoval,
  deleteEpisodeFile,
  downloadEpisode,
} from '../../api/series';
import { episodeFixture, seriesFixture } from '../../../test/seriesFixtures';
import { useFileRemoval } from './useFileRemoval';

/**
 * `Excluir` on a row's file (T44/T64/T67) and the undo that follows it: the second click writes,
 * the api's proof decides, the screen's own read closes the busy state, and only a confirmed
 * removal opens the window. Each refusal keeps the row where it is and says why.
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
    expect(screen.result.current.undo.notice?.key).toBe('1:1');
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
    expect(screen.result.current.undo.notice).toBeNull();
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
    expect(screen.result.current.undo.notice).toBeNull();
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
    expect(screen.result.current.undo.notice).toBeNull();
    expect(screen.setSeries).not.toHaveBeenCalled();
    expect(screen.result.current.removingKey).toBeNull();
  });

  it('writes nothing without a series', async () => {
    const screen = setup(null as never);

    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    expect(remove).not.toHaveBeenCalled();
    expect(screen.result.current.undo.notice).toBeNull();
  });

  it('undoes by downloading the episode again and re-reads the season', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: series() });
    downloadAgain.mockResolvedValueOnce({
      ok: true,
      item: {} as never,
      release: {} as never,
    });
    const screen = setup();
    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    act(() => screen.result.current.undo.undo());

    await waitFor(() => expect(downloadAgain).toHaveBeenCalledWith(7, 1, 1));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));
    expect(screen.toast.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Baixando de novo', tone: 'success' }),
    );
  });

  it('keeps the window open with the reason when the undo itself fails', async () => {
    remove.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce({ removed: true });
    settle.mockResolvedValueOnce({ action: 'download', reason: null, detail: series() });
    downloadAgain.mockResolvedValueOnce({
      ok: false,
      error: { message: 'sem seed' } as never,
    });
    const screen = setup();
    await act(async () => {
      await screen.result.current.deleteFile(row());
    });

    act(() => screen.result.current.undo.undo());

    await waitFor(() => expect(screen.result.current.undo.phase).toBe('failed'));
    expect(screen.result.current.undo.error).toBe('sem seed');
    expect(screen.result.current.undo.notice?.key).toBe('1:1');
  });
});
