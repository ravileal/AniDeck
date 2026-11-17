import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryPage } from './LibraryPage';
import { SidebarSearch } from './components/AppSidebar';
import type { AnimeMetadataDTO, EpisodeDTO, SeriesDTO } from '../api/types';

/**
 * T7.2 acceptance, end to end through the page and the real client, updated by T20.2, T21.1,
 * T26.4 and T42: the AniList search is inline in the header as a combobox, a result **opens the
 * preview** and creates nothing, the layout switcher and the card's monitor marker are untouched,
 * and the desktop page carries the "Lançando agora" column beside the library.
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

const stubApi = (
  handler: ApiHandler,
  seasonal: AnimeMetadataDTO[] = [],
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    // The side column is its own read; every test that is not about it answers an empty cour.
    if (url.startsWith('/api/v1/metadata/season'))
      return Promise.resolve(jsonResponse({ body: seasonal }));
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

/**
 * The page plus the rail's search, which is where T48 put the input. The term travels through the
 * URL (`?q=`), exactly as it does in the real shell.
 */
const renderPage = (): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/']}>
        <SidebarSearch />
        <Routes>
          <Route path="/" element={<LibraryPage />} />
          <Route path="/anilist/:id" element={<div>prévia do anime</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );

const searchFor = (value: string): void => {
  const input = screen.getByRole('combobox', { name: 'Buscar anime no AniList' });
  fireEvent.change(input, { target: { value } });
};

const searchInput = (): HTMLInputElement =>
  screen.getByRole('combobox', { name: 'Buscar anime no AniList' }) as HTMLInputElement;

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
    expect(screen.getByRole('combobox', { name: 'Buscar anime no AniList' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    searchFor('yagate');

    expect(
      await screen.findByText('Yagate Kimi ni Naru', undefined, { timeout: 3000 }),
    ).toBeTruthy();
    // Wait for the grid itself: the text above can also be the combobox's suggestion option.
    await waitFor(() => expect(document.querySelector('.ui-item--poster')).not.toBeNull());
    expect(screen.getByText('Bloom Into You')).toBeTruthy();
    // The subtitle is one line: English wins over the native title when AniList has both.
    expect(screen.queryByText('やがて君になる')).toBeNull();
    // The kit splits the meta line on `·` into its own spans, so compare the cell's text.
    expect(document.querySelector('.ui-item--poster .ui-item-meta')?.textContent).toBe(
      'TV · 2018 · 13 episódios',
    );
    // T42: the result carries no add control; the verb lives on the preview page.
    expect(screen.queryByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' })).toBeNull();

    const searchCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes('/api/v1/metadata/search'),
    );
    expect(searchCall?.[0]).toBe('/api/v1/metadata/search?q=yagate');
  }, 10_000);

  it('opens the preview when a result is clicked and never creates a series (T42)', async () => {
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
    searchFor('yagate');

    const link = await screen.findByRole(
      'link',
      { name: /Yagate Kimi ni Naru/ },
      { timeout: 3000 },
    );
    fireEvent.click(link);

    expect(await screen.findByText('prévia do anime')).toBeTruthy();
    // The result is "open", not "add": no dialog and no POST reached the api.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => methodOf(init) === 'POST')).toBe(false);
  });

  it('shows the sidebar search, the layout switcher and no add control on the page', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    expect(screen.getByRole('combobox', { name: 'Buscar anime no AniList' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Adicionar anime' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Adicionar à biblioteca' })).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Formato da biblioteca' })).toBeTruthy();

    // The library's own control still lives on the poster's top-right corner.
    expect(
      await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }),
    ).toBeTruthy();
  });

  it('fills the type-ahead after two characters and opens the highlighted entry with Enter', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    searchFor('yagate');

    const option = await screen.findByRole(
      'option',
      { name: /Yagate Kimi ni Naru/ },
      { timeout: 3000 },
    );
    fireEvent.keyDown(searchInput(), { key: 'ArrowDown' });
    expect(option.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(searchInput(), { key: 'Enter' });

    expect(await screen.findByText('prévia do anime')).toBeTruthy();
  });

  it('lists the current cour in a Lançando agora column that only opens previews', async () => {
    const fetchMock = stubApi(
      (url, init) => {
        if (url === '/api/v1/series' && methodOf(init) === 'GET') {
          return jsonResponse({ body: [yagateSeries] });
        }
        throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
      },
      [yagateMetadata],
    );

    renderPage();

    const aside = await screen.findByRole('complementary', { name: 'Lançando agora' });
    expect(within(aside).getByRole('heading', { name: 'Lançando agora' })).toBeTruthy();
    expect(within(aside).getByText(/Temporada \w+ de \d{4}/)).toBeTruthy();
    const link = within(aside).getByRole('link', { name: /Yagate Kimi ni Naru/ });
    expect(link.getAttribute('href')).toBe('/anilist/104103');

    const seasonCall = fetchMock.mock.calls.find(([input]) =>
      String(input).startsWith('/api/v1/metadata/season'),
    );
    expect(String(seasonCall?.[0])).toMatch(
      /^\/api\/v1\/metadata\/season\?season=[A-Z]+&year=\d{4}/u,
    );
    // The column never writes: opening a card is a route change, not an add.
    expect(fetchMock.mock.calls.some(([, init]) => methodOf(init) === 'POST')).toBe(false);
  });

  it('leaves the add flow to the preview: the search has no mode rows at all (T42)', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    searchFor('yagate');

    await screen.findByText('Yagate Kimi ni Naru', undefined, { timeout: 3000 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /Baixar tudo/ })).toBeNull();
    expect(screen.queryByText('Apenas adicionar')).toBeNull();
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
    // The side column has its own load; the library announces exactly one status for its grid.
    expect(screen.getAllByRole('status', { name: 'Carregando biblioteca' })).toHaveLength(1);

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

  it('removes a series from the card menu, keeps the files and empties the grid (T44)', async () => {
    let library: SeriesDTO[] = [yagateSeries];
    const deletes: string[] = [];

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: library });
      }
      if (url.startsWith('/api/v1/series/7?') && method === 'DELETE') {
        deletes.push(url);
        library = [];
        return jsonResponse({ status: 204 });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    // The verb is its own menu, next to the marker — not behind it.
    const menuTrigger = await screen.findByRole('button', {
      name: 'Ações de Yagate Kimi ni Naru',
    });
    expect(menuTrigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(menuTrigger);

    const menu = await screen.findByRole('menu', { name: 'Ações de Yagate Kimi ni Naru' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remover da biblioteca' }));

    // The confirmation names the series and how many episodes leave with it before anything is sent.
    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    expect(within(dialog).getByText(/Remover "Yagate Kimi ni Naru" da biblioteca\?/)).toBeTruthy();
    expect(within(dialog).getByText(/13 episódios saem junto com a série/)).toBeTruthy();
    expect(within(dialog).getByText(/Os arquivos continuam no disco/)).toBeTruthy();
    expect(deletes).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover' }));

    expect(await screen.findByText('Série removida')).toBeTruthy();
    // The disk is not part of the default: the contract's `deleteFiles=false` is spelled out.
    expect(deletes).toEqual(['/api/v1/series/7?deleteFiles=false']);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeNull(),
    );
    expect(await screen.findByText('Nenhuma série na biblioteca')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('unlinks the files only when the removal dialog asked for it (T44)', async () => {
    const deletes: string[] = [];

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url.startsWith('/api/v1/series/7?') && method === 'DELETE') {
        deletes.push(url);
        return jsonResponse({ status: 204 });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remover da biblioteca' }));

    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    fireEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Apagar também os arquivos do disco' }),
    );
    // The sentence follows the choice, so the user reads what the second click will do.
    expect(within(dialog).getByText(/Os arquivos também serão apagados do disco/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover' }));

    await waitFor(() => expect(deletes).toEqual(['/api/v1/series/7?deleteFiles=true']));
    expect(await screen.findByText('Yagate Kimi ni Naru · arquivos apagados')).toBeTruthy();
  });

  it('keeps the write on the page when the api refuses, with the dialog open (T44)', async () => {
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url.startsWith('/api/v1/series/7?') && method === 'DELETE') {
        return jsonResponse({
          status: 500,
          body: { statusCode: 500, error: 'internal_error', message: 'banco fora' },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remover da biblioteca' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover' }));

    expect(await within(dialog).findByText('banco fora')).toBeTruthy();
    // Nothing left the grid: a removal that failed must not look like one that worked.
    expect(screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeTruthy();
  });

  it('keeps the marker on monitoring: its dialog offers no removal (T44)', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse({ body: yagateDetail });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    const dialog = await openModeDialog();

    expect(within(dialog).queryByRole('button', { name: 'Remover da lista' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Apenas adicionar' })).toBeTruthy();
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
    expect(countdown?.textContent).toMatch(/^E05 em 2h( \d+min)?$/);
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

  it('clears the term and the results from the × button, back to the unfiltered library (T48)', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    await screen.findByRole('group', { name: 'Séries acompanhadas' });
    searchFor('yagate');

    expect(await screen.findByText('Busca no AniList')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.ui-item--poster')).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));

    expect(searchInput().value).toBe('');
    expect(screen.queryByText('Busca no AniList')).toBeNull();
    // The library never left: clearing is the unfiltered state, not an empty screen.
    expect(screen.getByRole('group', { name: 'Séries acompanhadas' })).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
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
    // Let the 400 ms panel search land before changing the term, so "previous results" is a real
    // grid the failing search must preserve (the 250 ms suggestion alone would not prove it).
    await waitFor(() => expect(document.querySelector('.ui-item--poster')).not.toBeNull());

    searchFor('yagate kimi');

    expect(
      await screen.findByText('AniList indisponível', undefined, { timeout: 3000 }),
    ).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(searchInput().value).toBe('yagate kimi');
  }, 10_000);
});
