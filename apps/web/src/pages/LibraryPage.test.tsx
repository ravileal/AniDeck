import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryPage } from './LibraryPage';
import type { AnimeMetadataDTO, EpisodeDTO, SeriesDTO } from '../api/types';

/**
 * T7.2 acceptance, end to end through the page and the real client, updated by T20.2, T21.1 and
 * T26.4: the AniList search is inline in the header, each result is a poster card whose cover `+`
 * asks for the monitoring mode, adding collapses the panel and reloads the library, `409
 * already_tracked` stays inline, and the card's marker opens the mode dialog (it toggled a boolean
 * before T26.4, which could not express the five modes).
 */

const yagateSeries: SeriesDTO = {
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
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const yagateMetadata: AnimeMetadataDTO = {
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  status: 'RELEASING',
  coverImage: null,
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
  aired,
  file: null,
  status: hasFile ? 'imported' : aired ? 'ready' : 'upcoming',
  download: null,
  pack: null,
  synthetic: false,
});

/** The detail read the mode dialog makes when it opens. */
const yagateDetail = {
  ...yagateSeries,
  episodes: [
    episode(1, { aired: true, hasFile: false }),
    episode(2, { aired: false, hasFile: false }),
  ],
  relations: [],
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

const methodOf = (init?: RequestInit): string => (init?.method ?? 'GET').toUpperCase();

const stubApi = (handler: ApiHandler): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const renderPage = (): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/']}>
        <LibraryPage />
      </MemoryRouter>
    </ToastProvider>,
  );

const searchFor = (value: string): void => {
  const input = screen.getByRole('textbox', { name: 'Buscar anime no AniList' });
  fireEvent.change(input, { target: { value } });
};

const searchInput = (): HTMLInputElement =>
  screen.getByRole('textbox', { name: 'Buscar anime no AniList' }) as HTMLInputElement;

const addFromResults = async (label = 'Baixar tudo e acompanhar'): Promise<void> => {
  fireEvent.click(await screen.findByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' }));
  const dialog = await screen.findByRole('dialog', { name: 'Adicionar Yagate Kimi ni Naru' });
  fireEvent.click(within(dialog).getByRole('button', { name: label }));
};

const addCall = (fetchMock: ReturnType<typeof vi.fn>): RequestInit | undefined =>
  fetchMock.mock.calls.find(
    ([input, init]) => String(input) === '/api/v1/series' && methodOf(init) === 'POST',
  )?.[1];

/** Clicks the card's marker and waits for the mode dialog with its rows. */
const openModeDialog = async (): Promise<HTMLElement> => {
  fireEvent.click(await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }));
  const dialog = await screen.findByRole('dialog', { name: 'Yagate Kimi ni Naru' });
  await within(dialog).findByRole('button', { name: 'Apenas adicionar' });
  return dialog;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('LibraryPage', () => {
  it('renders AniList search results from the mocked api without opening anything', async () => {
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    // The search box is part of the toolbar: no dialog, no click.
    expect(screen.getByRole('textbox', { name: 'Buscar anime no AniList' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    searchFor('yagate');

    expect(
      await screen.findByText('Yagate Kimi ni Naru', undefined, { timeout: 3000 }),
    ).toBeTruthy();
    expect(screen.getByText('Bloom Into You')).toBeTruthy();
    // The subtitle is one line: English wins over the native title when AniList has both.
    expect(screen.queryByText('やがて君になる')).toBeNull();
    // The kit splits the meta line on `·` into its own spans, so compare the cell's text.
    expect(document.querySelector('.ui-item--poster .ui-item-meta')?.textContent).toBe(
      'TV · 2018 · 13 episódios',
    );
    expect(screen.getByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' })).toBeTruthy();

    const searchCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes('/api/v1/metadata/search'),
    );
    expect(searchCall?.[0]).toBe('/api/v1/metadata/search?q=yagate');
  });

  it('shows only the search and the layout switcher in the header, leaving the cover monitor control intact', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    expect(screen.getByRole('textbox', { name: 'Buscar anime no AniList' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Adicionar anime' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Formato da biblioteca' })).toBeTruthy();

    // The library's own control still lives on the poster's top-right corner.
    expect(
      await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }),
    ).toBeTruthy();
  });

  it.each([
    ['Baixar tudo e acompanhar', 'all'],
    ['Baixar e acompanhar', 'future'],
    ['Apenas adicionar', 'none'],
  ])(
    'adds from a search result with %s, posting {anilistId, mode: %s}, clearing the term and reloading',
    async (label, mode) => {
      let library: SeriesDTO[] = [];
      let listCalls = 0;

      const fetchMock = stubApi((url, init) => {
        const method = methodOf(init);
        if (url === '/api/v1/series' && method === 'GET') {
          listCalls += 1;
          return jsonResponse({ body: library });
        }
        if (url === '/api/v1/series' && method === 'POST') {
          library = [yagateSeries];
          return jsonResponse({ status: 201, body: yagateSeries });
        }
        if (url.startsWith('/api/v1/metadata/search')) {
          return jsonResponse({ body: [yagateMetadata] });
        }
        throw new Error(`unexpected request: ${method} ${url}`);
      });

      renderPage();
      searchFor('yagate');

      expect(
        await screen.findByText('Yagate Kimi ni Naru', undefined, { timeout: 3000 }),
      ).toBeTruthy();
      await addFromResults(label);

      await waitFor(() => expect(addCall(fetchMock)).toBeDefined());
      expect(addCall(fetchMock)?.body).toBe(JSON.stringify({ anilistId: 104103, mode }));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' })).toBeNull(),
      );
      expect(searchInput().value).toBe('');
      await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));
    },
  );

  it('collapses the search panel, clears the term, toasts "Adicionado" and reloads after adding', async () => {
    let library: SeriesDTO[] = [];
    let listCalls = 0;

    const fetchMock = stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        listCalls += 1;
        return jsonResponse({ body: library });
      }
      if (url === '/api/v1/series' && method === 'POST') {
        library = [yagateSeries];
        return jsonResponse({ status: 201, body: yagateSeries });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    searchFor('yagate');
    await addFromResults();

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' })).toBeNull(),
    );
    expect(searchInput().value).toBe('');
    expect(await screen.findByText('Adicionado')).toBeTruthy();
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));

    // The card carries its mode marker on the cover corner: an `aria-pressed` button, not a switch
    // (T26.4 removed the list row's switch too, so both shapes offer the same control).
    expect(
      await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }),
    ).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();

    // The kit's ItemGrid is the list; the layout menu is the PageHeader's leading action.
    expect(screen.getByRole('group', { name: 'Séries acompanhadas' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '1 série' })).toBeTruthy();
    const switcher = screen.getByRole('radiogroup', { name: 'Formato da biblioteca' });
    expect(within(switcher).getAllByRole('radio')).toHaveLength(2);
    expect(
      within(switcher).getByRole('radio', { name: 'Grade' }).getAttribute('aria-checked'),
    ).toBe('true');

    fireEvent.click(within(switcher).getByRole('radio', { name: 'Lista' }));
    await waitFor(() => expect(document.querySelector('.ui-item-grid--list')).not.toBeNull());
    // In list mode the card becomes the kit's horizontal row.
    expect(document.querySelectorAll('.ui-item--start').length).toBeGreaterThan(0);

    expect(addCall(fetchMock)?.body).toBe(JSON.stringify({ anilistId: 104103, mode: 'all' }));
  });

  it('shows the inline message on 409 already_tracked and keeps the query and results', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url === '/api/v1/series' && methodOf(init) === 'POST') {
        return jsonResponse({ status: 409, body: { error: 'already_tracked' } });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    searchFor('yagate');
    await addFromResults();

    expect(await screen.findByText('Já está na biblioteca')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Adicionado')).toBeNull();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(searchInput().value).toBe('yagate');
  });

  it('keeps exactly one loading status announced while the skeleton cells stay decorative', async () => {
    let resolveList: (response: Response) => void = () => undefined;
    const listResponse = new Promise<Response>((resolve) => {
      resolveList = resolve;
    });

    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') return listResponse;
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    const status = screen.getByRole('status', { name: 'Carregando biblioteca' });
    expect(status.querySelectorAll('li[aria-hidden="true"]').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('status')).toHaveLength(1);

    resolveList(jsonResponse({ body: [yagateSeries] }));

    expect(await screen.findByRole('group', { name: 'Séries acompanhadas' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Carregando biblioteca' })).toBeNull();
  });

  it('opens the mode dialog from the card marker in both shapes, without navigating', async () => {
    const detailCalls: string[] = [];
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        detailCalls.push(url);
        return jsonResponse({ body: yagateDetail });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    const marker = await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    // The marker reports the state before the dialog opens; it no longer writes on click.
    expect(marker.getAttribute('aria-pressed')).toBe('true');
    expect(marker.closest('a')).toBeNull();

    fireEvent.click(marker);
    const gridDialog = await screen.findByRole('dialog', { name: 'Yagate Kimi ni Naru' });
    expect(await within(gridDialog).findByRole('button', { name: 'Baixar tudo' })).toBeTruthy();
    expect(detailCalls).toHaveLength(1);

    fireEvent.click(within(gridDialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // The same marker, now in the list row's action slot.
    const switcher = screen.getByRole('radiogroup', { name: 'Formato da biblioteca' });
    fireEvent.click(within(switcher).getByRole('radio', { name: 'Lista' }));
    await waitFor(() => expect(document.querySelector('.ui-item-grid--list')).not.toBeNull());

    const listMarker = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(listMarker.closest('.ui-item-actions')).not.toBeNull();
    fireEvent.click(listMarker);

    expect(await screen.findByRole('dialog', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    // Still on the library: the dialog is the whole click, and neither marker navigated.
    expect(screen.getByRole('heading', { name: '1 série' })).toBeTruthy();
  });

  it('removes a series from the dialog, empties the list and toasts "Série removida"', async () => {
    let library: SeriesDTO[] = [yagateSeries];
    let deleteCalls = 0;

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: library });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({ body: yagateDetail });
      }
      if (url.startsWith('/api/v1/series/7?') && method === 'DELETE') {
        deleteCalls += 1;
        library = [];
        return jsonResponse({ status: 204 });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    const dialog = await openModeDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover da lista' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar remoção' }));

    expect(await screen.findByText('Série removida')).toBeTruthy();
    expect(deleteCalls).toBe(1);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeNull(),
    );
    expect(await screen.findByText('Nenhuma série na biblioteca')).toBeTruthy();
  });

  it('shows the next-episode countdown on an airing card, from the page clock', async () => {
    // Two hours from the page's own clock: the ticker is page-level, so the test drives a relative
    // time and pins the exact label text in SeriesCard.test with a fixed `now`.
    const nextEpisodeAt = new Date(Date.now() + 2 * 60 * 60 * 1000 + 30_000).toISOString();

    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({
          body: [
            {
              ...yagateSeries,
              airingStatus: 'RELEASING',
              nextEpisodeNumber: 5,
              nextEpisodeAt,
            },
          ],
        });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const { container } = renderPage();

    await screen.findByRole('group', { name: 'Séries acompanhadas' });
    const countdown = container.querySelector('.series-card-countdown');
    expect(countdown).not.toBeNull();
    expect(countdown?.textContent).toMatch(/^E05 em 2h \d+min$/);
    expect(countdown?.getAttribute('title')).toBe(nextEpisodeAt);
  });

  it('offers Grade and Lista and applies the chosen layout to the grid', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const { container } = renderPage();

    const switcher = await screen.findByRole('radiogroup', { name: 'Formato da biblioteca' });
    expect(within(switcher).getAllByRole('radio')).toHaveLength(2);
    expect(within(switcher).getByRole('radio', { name: 'Grade' })).toBeTruthy();
    expect(within(switcher).getByRole('radio', { name: 'Lista' })).toBeTruthy();
    // The segments are icons: the words survive only as the accessible name and the tooltip.
    expect(screen.queryByText('Grade')).toBeNull();
    expect(screen.queryByText('Lista')).toBeNull();
    expect(container.querySelector('.ui-item-grid--grid')).not.toBeNull();
    // Grade is the gallery: the cover leads the cell in the poster variant.
    expect(container.querySelector('.ui-item--poster')).not.toBeNull();

    // The card line keeps the three facts and spells the count short ("13 eps"), with the kit
    // drawing a real dot between the parts instead of the middot glyph alone.
    const meta = container.querySelector('.ui-item--poster .ui-item-meta');
    expect(meta?.textContent).toBe('TV · 2018 · 13 eps');
    expect(meta?.querySelectorAll('.ui-item-meta-sep')).toHaveLength(2);

    fireEvent.click(within(switcher).getByRole('radio', { name: 'Lista' }));
    expect(container.querySelector('.ui-item-grid--list')).not.toBeNull();
    expect(container.querySelector('.ui-item--poster')).toBeNull();
  });

  it('keeps the query and previous results when the search api fails', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url === '/api/v1/metadata/search?q=yagate') {
        return jsonResponse({ body: [yagateMetadata] });
      }
      if (url === '/api/v1/metadata/search?q=yagate+kimi') {
        return jsonResponse({
          status: 503,
          body: {
            statusCode: 503,
            error: 'Service Unavailable',
            message: 'AniList indisponível',
          },
        });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    searchFor('yagate');

    expect(
      await screen.findByText('Yagate Kimi ni Naru', undefined, { timeout: 3000 }),
    ).toBeTruthy();

    searchFor('yagate kimi');

    expect(
      await screen.findByText('AniList indisponível', undefined, { timeout: 3000 }),
    ).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(searchInput().value).toBe('yagate kimi');
  });
});
