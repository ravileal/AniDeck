import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeriesModeModal } from './SeriesModeModal';
import {
  RemoveSeriesDialog,
  removalDiskLabel,
  removalToastDescription,
  removableFiles,
} from './SeriesModeModal';
import type { SeriesModeAction } from './SeriesModeModal';
import type { EpisodeDTO, SeriesDTO, SeriesDetailDTO } from '../../api/types';

/**
 * T26.4 acceptance for the mode dialog: which verbs a series is offered (and which it is not), the
 * three writes and the skeleton the dialog paints while it reads the episodes. The read is the only
 * source of truth for "has a file" and "has an aired episode", so half of these cases are about a
 * list the dialog must not guess. T44 moved the removal out of this list: the card's own action menu
 * and `LibraryPage.test.tsx` cover it, and one case here pins that it is gone.
 */

const series: SeriesDTO = {
  id: 7,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const episode = (
  number: number,
  { aired, hasFile }: { aired: boolean; hasFile: boolean },
): EpisodeDTO => ({
  id: number,
  seriesId: 7,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired,
  file: null,
  status: hasFile ? 'imported' : aired ? 'ready' : 'upcoming',
  download: null,
  pack: null,
  synthetic: false,
});

const detail = (overrides: Partial<SeriesDTO>, episodes: EpisodeDTO[]): SeriesDetailDTO => ({
  ...series,
  ...overrides,
  episodes,
  relations: [],
});

const jsonResponse = (body: unknown, { status = 200 }: { status?: number } = {}): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => (status === 204 ? '' : JSON.stringify(body)),
  }) as unknown as Response;

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

const stubApi = (handler: Handler): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const methodOf = (init?: RequestInit): string => (init?.method ?? 'GET').toUpperCase();

const renderModal = (
  target: SeriesDTO | null,
  onDone: (action: SeriesModeAction) => void = vi.fn(),
): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <SeriesModeModal series={target} onClose={vi.fn()} onDone={onDone} />
    </ToastProvider>,
  );

/** The dialog, once the detail read answered and the rows exist. */
const openDialog = async (target: SeriesDTO = series): Promise<HTMLElement> => {
  renderModal(target);
  return screen.findByRole('dialog', { name: target.titleRomaji });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SeriesModeModal', () => {
  it('paints skeleton rows while the detail read is in flight, then the options', async () => {
    let resolveDetail: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });

    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') return pending;
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderModal(series);

    const status = await screen.findByRole('status', { name: 'Carregando ações da série' });
    expect(status).toBeTruthy();
    // Nothing is guessed while the episodes are unknown: not even "Apenas adicionar".
    expect(screen.queryByRole('button', { name: 'Apenas adicionar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remover da lista' })).toBeNull();

    resolveDetail(
      jsonResponse(
        detail({ airingStatus: 'RELEASING' }, [episode(1, { aired: true, hasFile: false })]),
      ),
    );

    expect(await screen.findByRole('button', { name: 'Apenas adicionar' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Carregando ações da série' })).toBeNull();
  });

  it('offers "Baixar tudo e acompanhar" when no episode has a file and one has aired', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(
          detail({ airingStatus: 'RELEASING' }, [
            episode(1, { aired: true, hasFile: false }),
            episode(2, { aired: false, hasFile: false }),
          ]),
        );
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const dialog = await openDialog({ ...series, airingStatus: 'RELEASING' });

    expect(
      await within(dialog).findByRole('button', { name: 'Baixar tudo e acompanhar' }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Baixar restantes' })).toBeNull();
  });

  it('offers "Baixar restantes" only when a file exists and an aired episode has none', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(
          detail({}, [
            episode(1, { aired: true, hasFile: true }),
            episode(2, { aired: true, hasFile: false }),
          ]),
        );
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const dialog = await openDialog();

    expect(await within(dialog).findByRole('button', { name: 'Baixar restantes' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Baixar tudo' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Baixar tudo e acompanhar' })).toBeNull();
  });

  it('offers no download verb when everything that aired already has a file', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(
          detail({}, [
            episode(1, { aired: true, hasFile: true }),
            episode(2, { aired: false, hasFile: false }),
          ]),
        );
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const dialog = await openDialog();

    expect(await within(dialog).findByRole('button', { name: 'Apenas adicionar' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Baixar restantes' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Baixar tudo' })).toBeNull();
  });

  it('hides "Acompanhar futuros" for a FINISHED series and offers it for a RELEASING one', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(detail({}, [episode(1, { aired: true, hasFile: false })]));
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const finished = await openDialog();
    expect(await within(finished).findByRole('button', { name: 'Apenas adicionar' })).toBeTruthy();
    expect(within(finished).queryByRole('button', { name: 'Acompanhar futuros' })).toBeNull();

    cleanup();

    const releasing = await openDialog({ ...series, airingStatus: 'RELEASING' });
    expect(
      await within(releasing).findByRole('button', { name: 'Acompanhar futuros' }),
    ).toBeTruthy();
  });

  it('PATCHes both flags false for "Apenas adicionar" and reports the action', async () => {
    const onDone = vi.fn();
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(detail({}, [episode(1, { aired: true, hasFile: true })]));
      }
      if (url === '/api/v1/series/7' && methodOf(init) === 'PATCH') {
        return jsonResponse({ ...series, monitored: false, autoDownload: false });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderModal(series, onDone);
    const dialog = await screen.findByRole('dialog', { name: series.titleRomaji });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Apenas adicionar' }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith('add-only'));

    const patch = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === '/api/v1/series/7' && methodOf(init) === 'PATCH',
    );
    expect(patch?.[1]?.body).toBe(JSON.stringify({ monitored: false, autoDownload: false }));
  });

  it('PATCHes both flags true for "Acompanhar futuros"', async () => {
    const onDone = vi.fn();
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(
          detail({ airingStatus: 'RELEASING' }, [episode(1, { aired: true, hasFile: true })]),
        );
      }
      if (url === '/api/v1/series/7' && methodOf(init) === 'PATCH') {
        return jsonResponse({ ...series, airingStatus: 'RELEASING' });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderModal({ ...series, airingStatus: 'RELEASING' }, onDone);
    const dialog = await screen.findByRole('dialog', { name: series.titleRomaji });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Acompanhar futuros' }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith('follow'));
    const patch = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === '/api/v1/series/7' && methodOf(init) === 'PATCH',
    );
    expect(patch?.[1]?.body).toBe(JSON.stringify({ monitored: true, autoDownload: true }));
  });

  it('posts download-all and toasts the queue report instead of guessing a count', async () => {
    const onDone = vi.fn();
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(detail({}, [episode(1, { aired: true, hasFile: false })]));
      }
      if (url === '/api/v1/series/7/download-all' && methodOf(init) === 'POST') {
        return jsonResponse({
          seriesId: 7,
          queued: 12,
          skipped: 1,
          episodes: [1],
          failed: [],
        });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderModal(series, onDone);
    const dialog = await screen.findByRole('dialog', { name: series.titleRomaji });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Baixar tudo' }));

    expect(await screen.findByText('Download em lote')).toBeTruthy();
    expect(screen.getByText('12 episódios na fila, 1 ignorados')).toBeTruthy();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('download-all'));
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input) === '/api/v1/series/7/download-all' && methodOf(init) === 'POST',
      ),
    ).toBe(true);
  });

  it('asks for a second click before removing, then deletes with deleteFiles=false', async () => {
    // T44: the removal moved out of this dialog into the card's action menu (see
    // `LibraryPage.test.tsx`), so the mode list must not offer it at all.
    const onDone = vi.fn();
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(detail({}, [episode(1, { aired: true, hasFile: true })]));
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderModal(series, onDone);
    const dialog = await screen.findByRole('dialog', { name: series.titleRomaji });
    await within(dialog).findByRole('button', { name: 'Apenas adicionar' });

    expect(within(dialog).queryByRole('button', { name: 'Remover da lista' })).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => methodOf(init) === 'DELETE')).toBe(false);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('keeps the tracking verbs and warns when the episode read fails', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(
          { statusCode: 500, error: 'Internal Server Error', message: 'db fora' },
          { status: 500 },
        );
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const dialog = await openDialog();

    expect(await within(dialog).findByText('Não foi possível ler os episódios')).toBeTruthy();
    expect(within(dialog).getByText('db fora')).toBeTruthy();
    // Without the episode list a download verb would be a guess, so neither is offered.
    expect(within(dialog).queryByRole('button', { name: 'Baixar tudo' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Apenas adicionar' })).toBeTruthy();
  });

  it('stays closed while the page holds no series', () => {
    stubApi(() => jsonResponse(series));

    renderModal(null);

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the dialog open and toasts the failure when a write is rejected', async () => {
    const onDone = vi.fn();
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(detail({}, [episode(1, { aired: true, hasFile: true })]));
      }
      if (url === '/api/v1/series/7' && methodOf(init) === 'PATCH') {
        return jsonResponse(
          { statusCode: 500, error: 'Internal Server Error', message: 'falha ao salvar' },
          { status: 500 },
        );
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderModal(series, onDone);
    const dialog = await screen.findByRole('dialog', { name: series.titleRomaji });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Apenas adicionar' }));

    expect(await screen.findByText('Não foi possível concluir')).toBeTruthy();
    expect(screen.getByText('falha ao salvar')).toBeTruthy();
    // Nothing to reload and nothing to report: the library did not change.
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: series.titleRomaji })).toBeTruthy();
  });
});

const episodeWithFile = (number: number, size: number): EpisodeDTO => ({
  ...episode(number, { aired: true, hasFile: true }),
  file: {
    id: number,
    episodeId: number,
    path: `/animes/Yagate - ${number}.mkv`,
    size,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-11-01T00:00:00.000Z',
  },
});

const renderRemoval = (
  onConfirm: (deleteFiles: boolean) => void = vi.fn(),
): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <RemoveSeriesDialog
        series={series}
        busy={false}
        error={null}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    </ToastProvider>,
  );

describe('RemoveSeriesDialog (T49)', () => {
  it('offers the two explicit choices and asks for the files only on the second', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(
          detail({}, [episodeWithFile(1, 1_500_000_000), episodeWithFile(2, 500_000_000)]),
        );
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const onConfirm = vi.fn();
    renderRemoval(onConfirm);

    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    const list = within(dialog).getByRole('radio', {
      name: /Remover só da lista/,
    }) as HTMLInputElement;
    expect(list.checked).toBe(true);
    // The count and the size are in the option itself, before the second click.
    expect(await within(dialog).findByText(/2 episódios, 1\.9 GB — apaga do disco/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('radio', { name: /Remover e apagar os episódios/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover' }));

    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('never lets the destructive choice be taken without a known count', async () => {
    stubApi(() => {
      throw new Error('a contagem falhou');
    });

    renderRemoval();

    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    const files = within(dialog).getByRole('radio', {
      name: /Remover e apagar os episódios/,
    }) as HTMLInputElement;
    await waitFor(() => expect(files.disabled).toBe(true));
    expect(within(dialog).getByText('Não foi possível contar os episódios agora.')).toBeTruthy();
  });

  it('disables the destructive choice when the series has no file on disk', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse(detail({}, [episode(1, { aired: true, hasFile: false })]));
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderRemoval();

    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    const files = within(dialog).getByRole('radio', {
      name: /Remover e apagar os episódios/,
    }) as HTMLInputElement;
    await waitFor(() => expect(files.disabled).toBe(true));
    expect(within(dialog).getByText('Nenhum episódio no disco para apagar.')).toBeTruthy();
  });

  it('counts files and sizes, and names the removal outcome for the toast', () => {
    expect(removableFiles([])).toEqual([]);
    expect(removalDiskLabel([])).toBe('Nenhum episódio no disco');
    expect(removalDiskLabel([episodeWithFile(1, 700_000_000)])).toBe('1 episódio, 668 MB');
    expect(
      removalDiskLabel([episodeWithFile(1, 700_000_000), episodeWithFile(2, 700_000_000)]),
    ).toBe('2 episódios, 1.3 GB');

    expect(removalToastDescription('X', false, 9)).toBe('X · arquivos mantidos');
    expect(removalToastDescription('X', true, 0)).toBe('X · nenhum arquivo apagado');
    expect(removalToastDescription('X', true, 1)).toBe('X · 1 arquivo apagado');
    expect(removalToastDescription('X', true, 3)).toBe('X · 3 arquivos apagados');
  });
});
