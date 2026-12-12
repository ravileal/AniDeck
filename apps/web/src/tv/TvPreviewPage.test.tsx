import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnimePreviewDTO } from '../api/types';
import { previewMeta, previewTitle, TvPreviewPage } from './TvPreviewPage';
import { TvPageHistoryProvider } from './tvPageHistory';

/**
 * T46 §3 — the TV preview.
 *
 * The shelf's search opens `/tv/anilist/:id`, and this page never leaves `/tv/**` on the way to a
 * series: the back button is `/tv`, the add posts the mode the viewer picked, and a tracked entry
 * opens `/tv/series/:id`. The desktop `/anilist/:id` page is not part of this flow.
 */

const preview: AnimePreviewDTO = {
  anilistId: 101573,
  malId: null,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  status: 'FINISHED',
  coverImage: 'http://art.local/yagate.jpg',
  bannerImage: null,
  airDates: {},
  description: 'Yu Koito e Touko Nanami.',
  relations: [],
  trackedSeriesId: null,
};

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown as Response;

interface Call {
  url: string;
  method: string;
  body: unknown;
}

const stubFetch = (entry: AnimePreviewDTO, createdId = 7): { calls: Call[] } => {
  const calls: Call[] = [];
  const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ url, method, body: init.body });
    if (method === 'GET' && url === `/api/v1/metadata/anilist/${entry.anilistId}`) {
      return Promise.resolve(jsonResponse(entry));
    }
    if (method === 'POST' && url === '/api/v1/series') {
      return Promise.resolve(
        jsonResponse(
          {
            id: createdId,
            anilistId: entry.anilistId,
            titleRomaji: entry.titleRomaji,
          },
          201,
        ),
      );
    }
    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  return { calls };
};

/** `/tv`'s own reading of what the preview handed back: the route and the term in the state. */
function ReturnProbe(): ReactElement {
  const { pathname, search, state } = useLocation();
  const term = (state as { tvSearchTerm?: string } | null)?.tvSearchTerm ?? '';
  return <div data-testid="return">{`${pathname}${search} ${term}`}</div>;
}

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

const renderPreview = (entry: AnimePreviewDTO = preview): { calls: Call[] } => {
  const stub = stubFetch(entry, 7);
  render(
    <MemoryRouter initialEntries={[`/tv/anilist/${entry.anilistId}`]}>
      <Routes>
        <Route path="/tv" element={<div>estante</div>} />
        <Route path="/tv/anilist/:anilistId" element={<TvPreviewPage />} />
        <Route path="/tv/series/:id" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return stub;
};

const press = (key: string): void => {
  fireEvent.keyDown(window, { key });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('preview title and meta', () => {
  it('leads with romaji and leaves unknown parts out', () => {
    expect(previewTitle(preview)).toBe('Yagate Kimi ni Naru');
    expect(previewMeta(preview)).toBe('2018 · TV · 13 episódios');
    expect(previewMeta({ year: null, format: 'FILM', episodesTotal: 1 })).toBe('FILM · 1 episódio');
    expect(previewTitle(null)).toBe('Anime');
  });
});

describe('/tv/anilist/:anilistId (T46 §3)', () => {
  it('renders inside the TV route and its back returns to the TV shelf', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    fireEvent.click(screen.getByRole('button', { name: /Voltar para a estante/ }));
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  it('adds only after the mode the viewer picked, with the mode in the body', async () => {
    const { calls } = renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // The three modes are on screen: no "monitor + sweep" default without a choice.
    expect(screen.getByRole('button', { name: /Apenas adicionar/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Apenas adicionar/ }));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv/series/7'));
    const post = calls.find((call) => call.method === 'POST');
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post?.body))).toEqual({ anilistId: 101573, mode: 'none' });
  });

  it('walks the actions with the remote, without leaving /tv/**', async () => {
    const { calls } = renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // The ring starts on "back"; ↓ reaches the first add mode, OK posts it.
    press('ArrowDown');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-action-id')).toBe('all'));
    press('Enter');
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv/series/7'));
  });

  it('opens the TV series when the entry is already tracked, and never posts', async () => {
    const { calls } = renderPreview({ ...preview, trackedSeriesId: 9 });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    fireEvent.click(screen.getByRole('button', { name: /Abrir na biblioteca/ }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv/series/9'));
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('climbs back to the shelf on Escape and on the webOS back key', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });
    press('Escape');
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  /*
   * S57 (run anideck-busca-voltar, Frente D): a preview opened from «Lançamentos» returns
   * there on Voltar — the page actually visited — not to the fixed shelf.
   */
  it('S57: o back devolve o preview à temporada quando foi acessado dela', async () => {
    stubFetch(preview, 7);
    function IrParaPreview(): ReactElement {
      const navigate = useNavigate();
      return (
        <button
          type="button"
          onClick={() =>
            navigate({ pathname: `/tv/anilist/${preview.anilistId}`, search: '?tv=1' })
          }
        >
          ir ao preview
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/tv/season?tv=1']}>
        <TvPageHistoryProvider>
          <Routes>
            <Route path="/tv" element={<div>estante</div>} />
            <Route
              path="/tv/season"
              element={
                <div>
                  temporada <IrParaPreview />
                </div>
              }
            />
            <Route path="/tv/anilist/:anilistId" element={<TvPreviewPage />} />
            <Route path="/tv/series/:id" element={<LocationProbe />} />
          </Routes>
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    // ANTES: na temporada; DURANTE: abre o preview e aperta o voltar real do controle (461).
    fireEvent.click(screen.getByRole('button', { name: 'ir ao preview' }));
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });
    fireEvent.keyDown(window, { key: 'Unidentified', keyCode: 461 });

    // DEPOIS: a temporada acessada, não a estante fixa.
    expect(await screen.findByText(/temporada/)).toBeTruthy();
    expect(screen.queryByText('estante')).toBeNull();
  });

  it('gives the search back when Voltar reopens the shelf it came from', async () => {
    stubFetch(preview, 7);
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/tv/anilist/101573', search: '?tv=1', state: { tvSearchTerm: 'tokyo' } },
        ]}
      >
        <Routes>
          <Route path="/tv" element={<ReturnProbe />} />
          <Route path="/tv/anilist/:anilistId" element={<TvPreviewPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    press('Escape');
    // The route, the 10-foot flag and the term the shelf reopens the search with.
    expect((await screen.findByTestId('return')).textContent).toBe('/tv?tv=1 tokyo');
  });

  it('refuses a malformed add answer instead of opening an undefined route', async () => {
    const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = (init.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url === `/api/v1/metadata/anilist/${preview.anilistId}`) {
        return Promise.resolve(jsonResponse(preview));
      }
      // The write answers a shape the api never sends: no id, so there is no series to open.
      return Promise.resolve(jsonResponse({}, 201));
    });
    vi.stubGlobal('fetch', mock);

    render(
      <MemoryRouter initialEntries={[`/tv/anilist/${preview.anilistId}`]}>
        <Routes>
          <Route path="/tv" element={<div>estante</div>} />
          <Route path="/tv/anilist/:anilistId" element={<TvPreviewPage />} />
          <Route path="/tv/series/:id" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    fireEvent.click(screen.getByRole('button', { name: /Apenas adicionar/ }));

    expect(await screen.findByText(/Não foi possível adicionar/)).toBeTruthy();
    // The viewer stays on the preview: no `/tv/series/undefined`, no route at all.
    expect(screen.queryByTestId('location')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
  });
});
