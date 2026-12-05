import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedReleaseDTO, ReleaseDTO } from '../../api/types';
import { EpisodeOptionsModal } from './EpisodeOptionsModal';

/**
 * T19.2 acceptance for the options modal: the approved rows render in the API order, a row's
 * `Baixar` posts that release and closes on success, an empty answer offers a new search, and a
 * blocked grab keeps the modal open with a warning toast.
 */

const parsed: ParsedReleaseDTO = {
  resolution: '1080p',
  source: 'WEB',
  codec: 'h264',
  audio: ['jpn'],
  group: 'SubsPlease',
  season: 1,
  episodes: [5],
  isSeasonPack: false,
  isBatch: false,
  version: 1,
  subs: 'ptbr',
  confidence: 0.94,
};

const release = (overrides: Partial<ReleaseDTO> = {}): ReleaseDTO => ({
  id: 42,
  seriesId: 7,
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru - 05 [1080p][PT-BR]',
  guid: 'https://nyaa.si/view/1998395',
  infoHash: 'abc123',
  size: 1_500_000_000,
  seeders: 18,
  category: '1_2',
  parsed,
  score: 87,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: ['ptbr_signal'],
  file: null,
  publishedAt: '2025-07-26T20:18:52.000Z',
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const queueItem = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [5],
  state: 'queued',
  queuePriority: 0,
  jumpedAt: null,
  attempts: 0,
  lastError: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:00:00.000Z',
};

interface FakeResponseInit {
  status?: number;
  body?: unknown;
}

const jsonResponse = ({ status = 200, body }: FakeResponseInit = {}): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

type ApiHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

const stubApi = (handler: ApiHandler): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const methodOf = (init?: RequestInit): string => (init?.method ?? 'GET').toUpperCase();

/** `GET …/releases` answers `rows`; `POST /queue` is left to the caller. */
const releasesHandler =
  (rows: ReleaseDTO[]) =>
  (url: string, init?: RequestInit): Response => {
    if (url.startsWith('/api/v1/series/7/releases')) return jsonResponse({ body: rows });
    if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
      return jsonResponse({ status: 202, body: queueItem });
    }
    throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
  };

const renderModal = (
  options: { onGrabbed?: () => void; onClose?: () => void; season?: number } = {},
): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <EpisodeOptionsModal
        open
        seriesId={7}
        season={options.season ?? 1}
        episode={5}
        label="E05"
        onClose={options.onClose ?? ((): void => undefined)}
        onGrabbed={options.onGrabbed ?? ((): void => undefined)}
      />
    </ToastProvider>,
  );

const grabs = (
  fetchMock: ReturnType<typeof vi.fn>,
): { releaseId: number; season?: number; episodes?: number[] }[] =>
  fetchMock.mock.calls
    .filter(([input, init]) => String(input) === '/api/v1/queue' && methodOf(init) === 'POST')
    .map(
      ([, init]) =>
        JSON.parse(String(init?.body)) as {
          releaseId: number;
          season?: number;
          episodes?: number[];
        },
    );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EpisodeOptionsModal', () => {
  it('renders the approved rows in the API order and never a rejected one', async () => {
    stubApi(
      releasesHandler([
        release({ id: 1, title: 'Melhor lançamento', score: 90 }),
        release({
          id: 2,
          title: 'Lançamento rejeitado',
          score: -10,
          verdict: 'rejected',
          rejectedReason: 'episode_pack',
        }),
        release({ id: 3, title: 'Segundo lançamento', score: 61 }),
      ]),
    );

    renderModal();

    expect(await screen.findByText('E05 · Opções de download')).toBeTruthy();
    expect(screen.queryByText('Lançamento rejeitado')).toBeNull();
    await waitFor(() =>
      expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
        'Melhor lançamento',
        'Segundo lançamento',
      ]),
    );
  });

  it('posts the release of the clicked row and calls onGrabbed then onClose', async () => {
    const onGrabbed = vi.fn();
    const onClose = vi.fn();
    const fetchMock = stubApi(
      releasesHandler([
        release({ id: 1, title: 'Melhor lançamento', score: 90 }),
        release({ id: 3, title: 'Segundo lançamento', score: 61 }),
      ]),
    );

    renderModal({ onGrabbed, onClose });

    fireEvent.click(await screen.findByRole('button', { name: 'Baixar Segundo lançamento' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onGrabbed).toHaveBeenCalledTimes(1);
    expect(grabs(fetchMock)).toEqual([{ releaseId: 3, season: 1, episodes: [5] }]);
  });

  it('offers a new search when no approved release exists', async () => {
    const fetchMock = stubApi(releasesHandler([]));

    renderModal();

    expect(await screen.findByText('Nenhum lançamento aprovado para E05.')).toBeTruthy();

    const storedUrl = '/api/v1/series/7/releases?season=1&episode=5';
    const before = fetchMock.mock.calls.filter(([input]) => String(input) === storedUrl).length;
    expect(before).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Buscar novamente' }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([input]) => String(input) === storedUrl).length).toBe(
        before + 1,
      ),
    );
  });

  it('keeps the modal open and toasts Download bloqueado on a 409 release_blocked', async () => {
    const onClose = vi.fn();
    stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
        return jsonResponse({
          status: 409,
          body: {
            statusCode: 409,
            error: 'release_blocked',
            message: 'info_hash bloqueado: target_exists',
          },
        });
      }
      return releasesHandler([release({ id: 1, title: 'Melhor lançamento' })])(url, init);
    });

    renderModal({ onClose });

    fireEvent.click(await screen.findByRole('button', { name: 'Baixar Melhor lançamento' }));

    expect(await screen.findByText('Download bloqueado')).toBeTruthy();
    expect(screen.getByText('info_hash bloqueado: target_exists')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('lists points, language, seeders, size and tracker in that order', async () => {
    stubApi(releasesHandler([release({ id: 1, file: null })]));

    renderModal();

    expect(await screen.findByText('87 pontos · PT-BR · 18 seeders · 1.4 GB · nyaa')).toBeTruthy();
  });

  it('states an unknown seeder count as a dash, never as null or zero (T23.1)', async () => {
    // TokyoTosho's feed carries no count: the API sends `null` and the row must not print it.
    stubApi(releasesHandler([release({ id: 1, seeders: null })]));

    renderModal();

    expect(await screen.findByText('87 pontos · PT-BR · — seeders · 1.4 GB · nyaa')).toBeTruthy();
    expect(screen.queryByText(/null seeders/)).toBeNull();
  });

  it('shows the size of the file a pack row would fetch', async () => {
    stubApi(
      releasesHandler([
        release({
          id: 1,
          title: 'Yagate Kimi ni Naru [BD_SUBS][1080p]',
          file: '[BD_SUBS] Yagate Kimi ni Naru - S01E05 [1080p].mkv',
          fileSize: 322_122_547,
          parsed: { ...parsed, episodes: [1, 2, 3, 4, 5], isSeasonPack: true },
        }),
      ]),
    );

    renderModal();

    expect(await screen.findByText('87 pontos · PT-BR · 18 seeders · 307 MB · nyaa')).toBeTruthy();
    expect(screen.queryByText(/1\.4 GB/)).toBeNull();
  });

  it('marks the pack total as pack when the file size is unknown', async () => {
    stubApi(
      releasesHandler([
        release({
          id: 1,
          title: 'Yagate Kimi ni Naru [BD_SUBS][1080p]',
          file: '[BD_SUBS] Yagate Kimi ni Naru - S01E05 [1080p].mkv',
          fileSize: null,
          parsed: { ...parsed, episodes: [1, 2, 3, 4, 5], isSeasonPack: true },
        }),
      ]),
    );

    renderModal();

    expect(
      await screen.findByText('87 pontos · PT-BR · 18 seeders · 1.4 GB (pack) · nyaa'),
    ).toBeTruthy();
  });

  it('puts the file name first and the pack title smaller in a pack row', async () => {
    const packTitle = 'Yagate Kimi ni Naru [BD_SUBS][1080p]';
    const fileName = '[BD_SUBS] Yagate Kimi ni Naru - S01E05 [1080p].mkv';
    stubApi(
      releasesHandler([
        release({
          id: 1,
          title: packTitle,
          file: fileName,
          fileSize: 322_122_547,
          parsed: { ...parsed, episodes: [1, 2, 3, 4, 5], isSeasonPack: true },
        }),
      ]),
    );

    renderModal();

    const file = await screen.findByText(fileName);
    const title = screen.getByText(packTitle);

    expect(file.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(title.getAttribute('style')).toContain('font-size: 12px');
    expect(file.className).not.toContain('ui-form-hint');
  });
});

/**
 * T20.1 — a pack row names the episode file it would fetch, under the title exactly like the
 * scoring preview. A row the api could not name answers no line at all; it never guesses.
 */
describe('EpisodeOptionsModal — the pack file (T20.1)', () => {
  it('renders no file line when the api answered file: null', async () => {
    stubApi(releasesHandler([release({ id: 1, title: 'Melhor lançamento', file: null })]));

    renderModal();

    expect(await screen.findByText('Melhor lançamento')).toBeTruthy();
    expect(document.querySelector('.ui-form-hint')).toBeNull();
  });

  it('keeps the grab body naming the episode', async () => {
    const fetchMock = stubApi(
      releasesHandler([
        release({
          id: 42,
          title: 'Pacote',
          file: 'Yagate Kimi ni Naru - S01E05.mkv',
          parsed: { ...parsed, episodes: [1, 2, 3, 4, 5], isSeasonPack: true },
        }),
      ]),
    );

    renderModal();

    fireEvent.click(await screen.findByRole('button', { name: 'Baixar Pacote' }));

    await waitFor(() =>
      expect(grabs(fetchMock)).toEqual([{ releaseId: 42, season: 1, episodes: [5] }]),
    );
  });
});

/**
 * T26.3 — the row's `Baixar` sits on the title's line.
 *
 * The row is a two-column grid whose baseline is the title: a wrapped title grows the left column
 * and the button stays where it was, instead of drifting down to the meta line.
 */
describe('EpisodeOptionsModal — the release row layout (T26.3)', () => {
  it('aligns Baixar with the title line and keeps it from shrinking', async () => {
    stubApi(releasesHandler([release({ id: 1, title: 'Melhor lançamento' })]));

    renderModal();

    const grab = await screen.findByRole('button', { name: 'Baixar Melhor lançamento' });
    const row = grab.parentElement as HTMLElement;
    expect(row.style.display).toBe('grid');
    expect(row.style.alignItems).toBe('baseline');
    expect(row.style.gridTemplateColumns).toContain('1fr');
    expect(grab.style.flexShrink).toBe('0');

    // The text block keeps the flexible column, so a long title wraps inside it.
    const text = row.firstElementChild as HTMLElement;
    expect(['0', '0px']).toContain(text.style.minWidth);
  });
});
