import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseDTO } from '../../api/types';
import { EpisodeOptionsModal } from '../components/EpisodeOptionsModal';

/**
 * The picker's own cycle: loading, success, empty, error and the retry, plus the answer that arrives
 * out of order.
 *
 * The modal is opened from a row, closed, and opened again on another episode; the second read can
 * land before the first. The payload that must reach the screen is the one of the episode the user is
 * looking at, so the stale answer is ignored — including when the transport never honours the abort.
 */

const fetchEpisodeOptions = vi.fn();

vi.mock('../../api/releases', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/releases')>();
  return { ...actual, fetchEpisodeOptions: (...args: unknown[]) => fetchEpisodeOptions(...args) };
});

afterEach(() => {
  cleanup();
  fetchEpisodeOptions.mockReset();
});

const release = (id: number, title: string): ReleaseDTO => ({
  id,
  seriesId: 7,
  indexer: 'nyaa',
  title,
  guid: `https://nyaa.si/view/${id}`,
  infoHash: null,
  size: 1_000_000_000,
  seeders: 12,
  category: 'Anime',
  parsed: {
    resolution: '1080p',
    source: 'WEB',
    codec: 'h265',
    audio: ['jpn'],
    group: 'SubsPlease',
    season: 1,
    episodes: [2],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 1,
  },
  score: 90,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  file: null,
  fileSize: null,
  publishedAt: null,
  fetchedAt: '2026-11-27T00:00:00.000Z',
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

function Picker({ episode, season = 1 }: { episode: number; season?: number }): React.ReactElement {
  return (
    <ToastProvider>
      <EpisodeOptionsModal
        open
        seriesId={7}
        season={season}
        episode={episode}
        label={`E0${episode}`}
        onClose={() => undefined}
        onGrabbed={() => undefined}
      />
    </ToastProvider>
  );
}

describe('the picker while the read is in flight', () => {
  it('says it is searching and shows no list yet', () => {
    fetchEpisodeOptions.mockReturnValue(new Promise(() => undefined));
    render(<Picker episode={2} />);

    expect(screen.getByRole('status', { name: 'Buscando lançamentos' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Baixar \[/ })).toBeNull();
  });

  it('draws every approved release once the read lands', async () => {
    fetchEpisodeOptions.mockResolvedValue({
      releases: [release(1, '[SubsPlease] Yagane - 02 (1080p)')],
      searched: false,
    });
    render(<Picker episode={2} />);

    const dialog = screen.getByRole('dialog', { name: 'E02 · Opções de download' });
    expect(
      await within(dialog).findByRole('button', { name: /Baixar \[SubsPlease\]/ }),
    ).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Buscando lançamentos' })).toBeNull();
  });

  it('an empty answer is said in words, with a second search offered', async () => {
    fetchEpisodeOptions.mockResolvedValue({ releases: [], searched: true });
    render(<Picker episode={2} />);

    expect(await screen.findByText('Nenhum lançamento aprovado para E02.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Buscar novamente' })).toBeTruthy();
  });
});

describe('the picker after a failed read', () => {
  it('shows the api sentence and the retry, and the retry really asks again', async () => {
    fetchEpisodeOptions
      .mockRejectedValueOnce(new Error('O indexador não respondeu'))
      .mockResolvedValueOnce({
        releases: [release(2, '[Erai] Yagate - 02 (1080p)')],
        searched: false,
      });

    render(<Picker episode={2} />);
    expect(await screen.findByText('Não foi possível buscar lançamentos')).toBeTruthy();
    expect(screen.getByText('O indexador não respondeu')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByRole('button', { name: /Baixar \[Erai\]/ })).toBeTruthy();
    await waitFor(() => expect(fetchEpisodeOptions).toHaveBeenCalledTimes(2));

    // Both reads asked for the same episode: the retry never drifts to another row.
    for (const call of fetchEpisodeOptions.mock.calls) {
      expect(call[1]).toEqual({ season: 1, episode: 2 });
    }
  });
});

describe('an answer that arrives out of order', () => {
  it('the older read cannot overwrite the newer episode', async () => {
    const first = deferred<{ releases: ReleaseDTO[]; searched: boolean }>();
    const second = deferred<{ releases: ReleaseDTO[]; searched: boolean }>();
    fetchEpisodeOptions.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const { rerender } = render(<Picker episode={2} />);
    rerender(<Picker episode={3} />);

    // The newer episode lands first...
    second.resolve({ releases: [release(3, '[Nova] Episódio 03')], searched: false });
    expect(await screen.findByRole('button', { name: /Baixar \[Nova\]/ })).toBeTruthy();

    // ...and the older answer, arriving last, is dropped instead of replacing it.
    first.resolve({ releases: [release(2, '[Velha] Episódio 02')], searched: false });
    await waitFor(() => expect(screen.queryByText(/\[Velha\]/)).toBeNull());
    expect(screen.queryByRole('button', { name: /Baixar \[Velha\]/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Baixar \[Nova\]/ })).toBeTruthy();
  });
});
