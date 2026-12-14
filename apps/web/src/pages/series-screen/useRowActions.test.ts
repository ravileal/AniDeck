import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../api/client';
import { getPlayback } from '../../api/playback';
import { fetchEpisodeOptions } from '../../api/releases';
import { patchEpisodeWatched, setEpisodeMonitored } from '../../api/series';
import { episodeFixture, seriesFixture } from '../../../test/seriesFixtures';
import { useRowActions } from './useRowActions';

/**
 * The verbs of one row (T19.2, T20.1, T47): a success re-reads the season, a refusal raises one
 * toast with the api's own words, and a press that names nothing writes nothing.
 */

const grab = vi.hoisted(() => vi.fn());

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      cancelQueueItem: vi.fn(),
      cancelQueueEpisodeItem: vi.fn(),
      retryQueueItem: vi.fn(),
      jumpQueueItem: vi.fn(),
    },
  };
});

vi.mock('../../api/releases', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/releases')>();
  return { ...actual, fetchEpisodeOptions: vi.fn() };
});

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn() };
});

vi.mock('../../api/series', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/series')>();
  return { ...actual, setEpisodeMonitored: vi.fn(), patchEpisodeWatched: vi.fn() };
});

vi.mock('../components/useGrabRelease', () => ({
  useGrabRelease: () => ({ grab, grabbingId: null }),
}));

const options = vi.mocked(fetchEpisodeOptions);
const playback = vi.mocked(getPlayback);
const monitor = vi.mocked(setEpisodeMonitored);
const watched = vi.mocked(patchEpisodeWatched);
const cancel = vi.mocked(api.cancelQueueItem);
const cancelEpisodeItem = vi.mocked(api.cancelQueueEpisodeItem);
const retry = vi.mocked(api.retryQueueItem);
const jump = vi.mocked(api.jumpQueueItem);

const release = { id: 31, title: 'Yagate - 01' } as never;

const setup = (series = seriesFixture({ season: 1, format: 'TV' })) => {
  const reload = vi.fn();
  const toast = { showToast: vi.fn(), dismissToast: vi.fn() };
  const begin = vi.fn();
  const end = vi.fn();
  const hook = renderHook(() => useRowActions({ series, reload, toast, begin, end }));
  return { ...hook, series, reload, toast, begin, end };
};

const row = () =>
  episodeFixture({
    id: 101,
    season: 1,
    number: 1,
    download: {
      queueItemId: 'queue-1',
      infoHash: null,
      phase: 'downloading',
      prepareError: null,
      lastError: null,
    } as never,
  });

beforeEach(() => {
  grab.mockReset();
  options.mockReset();
  playback.mockReset();
  monitor.mockReset();
  watched.mockReset();
  cancel.mockReset();
  cancelEpisodeItem.mockReset();
  retry.mockReset();
  jump.mockReset();
});

describe('useRowActions', () => {
  it('grabs the first approved release, narrowed to the clicked episode, then re-reads', async () => {
    options.mockResolvedValueOnce({ releases: [release], searched: false });
    grab.mockResolvedValueOnce({ ok: true, item: { id: 'queue-1' } });
    const screen = setup();

    act(() => screen.result.current.grabEpisode(row()));

    await waitFor(() => expect(grab).toHaveBeenCalledTimes(1));
    expect(options).toHaveBeenCalledWith(7, { season: 1, episode: 1 });
    expect(grab).toHaveBeenCalledWith(release, { season: 1, episodes: [1] });
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));
    expect(screen.end).toHaveBeenCalledTimes(1);
  });

  it('warns instead of grabbing when the api approved nothing', async () => {
    options.mockResolvedValueOnce({ releases: [], searched: true });
    const screen = setup();

    act(() => screen.result.current.grabEpisode(row()));

    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Nenhum lançamento aprovado', tone: 'warning' }),
      ),
    );
    expect(grab).not.toHaveBeenCalled();
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.end).toHaveBeenCalledTimes(1);
  });

  it('names a failed release read and grabs nothing', async () => {
    options.mockRejectedValueOnce(new Error('indexers fora'));
    const screen = setup();

    act(() => screen.result.current.grabEpisode(row()));

    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Não foi possível buscar lançamentos', tone: 'danger' }),
      ),
    );
    expect(screen.toast.showToast.mock.calls[0]?.[0].description).toContain('indexers fora');
    expect(grab).not.toHaveBeenCalled();
  });

  it('keeps the row and names the block when the api refuses the grab', async () => {
    options.mockResolvedValueOnce({ releases: [release], searched: false });
    grab.mockResolvedValueOnce({
      ok: false,
      blocked: new ApiError(409, 'release_blocked', 'já existe um download'),
    });
    const screen = setup();

    act(() => screen.result.current.grabEpisode(row()));

    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Download bloqueado', tone: 'warning' }),
      ),
    );
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.end).toHaveBeenCalledTimes(1);
  });

  it('cancels the queue row the episode names', async () => {
    cancel.mockResolvedValueOnce({} as never);
    const screen = setup();

    act(() => screen.result.current.cancelEpisode(row()));

    await waitFor(() => expect(cancel).toHaveBeenCalledWith('queue-1'));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));
  });

  it('spec 51: cancels only this episode when the covering item has more than one', async () => {
    cancelEpisodeItem.mockResolvedValueOnce({} as never);
    const screen = setup();
    const multi = episodeFixture({
      id: 101,
      season: 1,
      number: 26,
      pack: { position: 2, total: 2 },
      download: {
        queueItemId: 'queue-1',
        infoHash: null,
        phase: 'downloading',
        prepareError: null,
        lastError: null,
      } as never,
    });

    act(() => screen.result.current.cancelEpisode(multi));

    await waitFor(() => expect(cancelEpisodeItem).toHaveBeenCalledWith('queue-1', 26));
    expect(cancel).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));
  });

  it('names a failed cancel and re-reads nothing', async () => {
    cancel.mockRejectedValueOnce(new Error('já terminou'));
    const screen = setup();

    act(() => screen.result.current.cancelEpisode(row()));

    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Não foi possível cancelar', tone: 'danger' }),
      ),
    );
    expect(screen.reload).not.toHaveBeenCalled();
  });

  it('writes nothing for a verb the row does not offer', () => {
    const screen = setup();

    act(() => screen.result.current.cancelEpisode(episodeFixture()));
    act(() => screen.result.current.retryEpisode(episodeFixture()));

    expect(cancel).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
    expect(screen.begin).not.toHaveBeenCalled();
  });

  it('jumps the covering queue row and re-reads the season', async () => {
    jump.mockResolvedValueOnce({} as never);
    const screen = setup();

    act(() => screen.result.current.jumpEpisode(row()));

    await waitFor(() => expect(jump).toHaveBeenCalledWith('queue-1'));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));
  });

  it('names a failed jump with the queue word', async () => {
    jump.mockRejectedValueOnce(new Error('cliente fora'));
    const screen = setup();

    act(() => screen.result.current.jumpEpisode(row()));

    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Não foi possível furar a fila', tone: 'danger' }),
      ),
    );
    expect(screen.reload).not.toHaveBeenCalled();
  });

  it('removes a waiting row through the cancel, with its own toast', async () => {
    cancel.mockResolvedValueOnce({} as never);
    const screen = setup();

    act(() => screen.result.current.removeFromQueue(row()));

    await waitFor(() => expect(cancel).toHaveBeenCalledWith('queue-1'));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));

    cancel.mockRejectedValueOnce(new Error('já terminou'));
    act(() => screen.result.current.removeFromQueue(row()));
    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Não foi possível remover da fila', tone: 'danger' }),
      ),
    );
  });

  it('retries the queue row and re-reads', async () => {
    retry.mockResolvedValueOnce({} as never);
    const screen = setup();

    act(() => screen.result.current.retryEpisode(row()));

    await waitFor(() => expect(retry).toHaveBeenCalledWith('queue-1'));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));
  });

  it('re-reads the playback on a preparation retry, and refuses a player that will not serve', async () => {
    playback.mockResolvedValueOnce({ enabled: true, hls_url: '/hls/1.m3u8' } as never);
    const screen = setup();
    act(() => screen.result.current.retryPrepare(row()));
    await waitFor(() => expect(playback).toHaveBeenCalledWith('episode', 101));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));

    playback.mockResolvedValueOnce({ enabled: false, hls_url: null } as never);
    act(() => screen.result.current.retryPrepare(row()));
    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Não foi possível preparar o episódio', tone: 'danger' }),
      ),
    );
  });

  it('writes the monitor flag and re-reads on success; keeps the row on failure', async () => {
    monitor.mockResolvedValueOnce({} as never);
    const screen = setup();
    act(() => screen.result.current.monitorEpisode(row(), false));
    await waitFor(() => expect(monitor).toHaveBeenCalledWith(7, 1, 1, false));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));

    monitor.mockRejectedValueOnce(new Error('api fora'));
    act(() => screen.result.current.monitorEpisode(row(), true));
    await waitFor(() =>
      expect(screen.toast.showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Não foi possível atualizar', tone: 'danger' }),
      ),
    );
  });

  it('writes the watched marker and re-reads', async () => {
    watched.mockResolvedValueOnce({} as never);
    const screen = setup();

    act(() => screen.result.current.watchedEpisode(row(), true));

    await waitFor(() => expect(watched).toHaveBeenCalledWith(7, 1, 1, true));
    await waitFor(() => expect(screen.reload).toHaveBeenCalledTimes(1));
  });

  it('opens and closes both modals on the row that asked', () => {
    const screen = setup();
    const picked = row();

    act(() => screen.result.current.openDownload(picked));
    expect(screen.result.current.downloadEpisode).toBe(picked);
    act(() => screen.result.current.closeDownload());
    expect(screen.result.current.downloadEpisode).toBeNull();

    act(() => screen.result.current.openOptions(picked));
    expect(screen.result.current.optionsEpisode).toBe(picked);
    act(() => screen.result.current.closeOptions());
    expect(screen.result.current.optionsEpisode).toBeNull();
  });
});
