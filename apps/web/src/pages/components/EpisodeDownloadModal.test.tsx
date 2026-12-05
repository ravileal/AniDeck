import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDownloadDTO, EpisodeDTO } from '../../api/types';
import { EpisodeDownloadModal } from './EpisodeDownloadModal';

/**
 * T9.17 acceptance for the download modal: the title names the episode, every provenance row is a
 * `ListRow`, the pack line reads `Sim · E01–E03`, a 404 is a neutral alert that keeps the modal
 * open, and the request only happens while the modal is open.
 */

const episode: EpisodeDTO = {
  id: 100,
  seriesId: 7,
  season: 1,
  number: 3,
  title: 'O terceiro episódio',
  airDate: '2018-10-19T15:30:00.000Z',
  monitored: true,
  hasFile: true,
  download: null,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
  file: null,
  status: 'imported',
  pack: null,
  synthetic: false,
};

const download = (overrides: Partial<EpisodeDownloadDTO> = {}): EpisodeDownloadDTO => ({
  queueItemId: '11111111-2222-3333-4444-555555555555',
  state: 'imported',
  phase: 'imported',
  prepareError: null,
  jumpedAt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:10:00.000Z',
  pack: true,
  season: 1,
  episodes: [1, 2, 3],
  torrent: {
    indexer: 'nyaa',
    title: '[SubsPlease] Yagate - 01-03 [1080p][PT-BR]',
    guid: 'https://nyaa.si/view/1998395',
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    size: 1_500_000_000,
    seeders: 18,
    category: '1_2',
    publishedAt: '2025-07-26T20:18:52.000Z',
    score: 87,
    verdict: 'accepted',
  },
  transitions: [],
  file: {
    id: 9,
    episodeId: 100,
    path: '/library/Yagate/E03.mkv',
    size: 1_400_000_000,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-10-30T03:10:00.000Z',
  },
  ...overrides,
});

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const stubApi = (
  handler: (url: string) => Response | Promise<Response>,
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : String(input);
    return Promise.resolve(handler(url));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const renderModal = (
  options: { open?: boolean; onClose?: () => void } = {},
): ReturnType<typeof render> =>
  render(
    <EpisodeDownloadModal
      open={options.open ?? true}
      seriesId={7}
      episode={episode}
      onClose={options.onClose ?? ((): void => undefined)}
    />,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EpisodeDownloadModal', () => {
  it('renders the provenance rows of the covering download', async () => {
    stubApi(() => jsonResponse(200, download()));

    renderModal();

    expect(await screen.findByText('E03 · O terceiro episódio')).toBeTruthy();
    expect(await screen.findByText('Indexador')).toBeTruthy();

    for (const label of [
      'Título do release',
      'Tamanho',
      'Seeders',
      'Categoria',
      'Publicado em',
      'Infohash',
      'Adicionado em',
      'Estado',
      'Pacote',
      'Arquivo',
      'Tamanho do arquivo',
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }

    expect(screen.getByText('nyaa')).toBeTruthy();
    expect(screen.getByText('[SubsPlease] Yagate - 01-03 [1080p][PT-BR]')).toBeTruthy();
    expect(screen.getByText('1.4 GB')).toBeTruthy();
    expect(screen.getByText('18')).toBeTruthy();
    expect(screen.getByText('1_2')).toBeTruthy();
    expect(screen.getByText('26/07/2025, 20:18')).toBeTruthy();
    expect(screen.getByText('0123456789abcdef0123456789abcdef01234567')).toBeTruthy();
    expect(screen.getByText('Importado')).toBeTruthy();
    expect(screen.getByText('Sim · E01–E03')).toBeTruthy();
    expect(screen.getByText('/library/Yagate/E03.mkv')).toBeTruthy();
    expect(screen.getByText('1.3 GB')).toBeTruthy();
  });

  it('reads Pacote as Não for a single-episode download and tolerates no release', async () => {
    stubApi(() =>
      jsonResponse(200, download({ pack: false, episodes: [3], torrent: null, file: null })),
    );

    renderModal();

    expect(await screen.findByText('Não')).toBeTruthy();
    // Six provenance rows fall back to the muted dash; there is no file row at all.
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(6);
    expect(screen.queryByText('Arquivo')).toBeNull();
  });

  it('shows a neutral alert and stays open on 404', async () => {
    stubApi(() => jsonResponse(404, { error: 'no_download' }));

    renderModal();

    expect(await screen.findByText('Nenhum download registrado para este episódio')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows a skeleton while the request is in flight', async () => {
    let resolve: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((settle) => {
      resolve = settle;
    });
    stubApi(() => pending);

    renderModal();

    expect(screen.getByRole('status', { name: 'Carregando download' })).toBeTruthy();

    resolve(jsonResponse(200, download()));
    expect(await screen.findByText('E03 · O terceiro episódio')).toBeTruthy();
  });

  it('does not fetch while closed and asks the episode route when opened', async () => {
    const fetchMock = stubApi(() => jsonResponse(200, download()));

    const { rerender } = renderModal({ open: false });
    expect(fetchMock).not.toHaveBeenCalled();

    rerender(
      <EpisodeDownloadModal open seriesId={7} episode={episode} onClose={(): void => undefined} />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v1/series/7/episodes/1/3/download');
  });
});
