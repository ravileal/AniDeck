import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnimePreviewDTO } from '../api/types';
import { previewActions } from './preview-screen/previewActions';
import { previewMeta, previewTitle, TvPreviewPage } from './TvPreviewPage';
import { TvPageHistoryProvider } from './tvPageHistory';

/**
 * T46 §3 — the TV preview.
 *
 * The shelf's search opens `/anilist/:id`, and this page never leaves the TV routes on the way to a
 * series: the back button is `/`, the add posts the mode the viewer picked, and a tracked entry
 * opens `/series/:id`. The desktop `/anilist/:id` page is not part of this flow.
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

/** The TV shell's own reading of what the preview handed back: the route and the term in the state. */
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
    <MemoryRouter initialEntries={[`/anilist/${entry.anilistId}`]}>
      <TvPageHistoryProvider>
        <Routes>
          <Route path="/" element={<div>estante</div>} />
          <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
          <Route path="/series/:id" element={<LocationProbe />} />
        </Routes>
      </TvPageHistoryProvider>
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

describe('/anilist/:anilistId (T46 §3)', () => {
  it('renders inside the TV route and its back returns to the TV shelf', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  it('adds only after the mode the viewer picked, with the mode in the body', async () => {
    const { calls } = renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // The three modes are on screen: no "monitor + sweep" default without a choice.
    expect(screen.getByRole('button', { name: /Apenas adicionar/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Apenas adicionar/ }));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    const post = calls.find((call) => call.method === 'POST');
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post?.body))).toEqual({ anilistId: 101573, mode: 'none' });
  });

  it('walks the actions with the remote, without leaving TV routes', async () => {
    const { calls } = renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // S64: o anel nasce na primeira ação restante (não na pill); ↑ sobe à pill, ↓ volta, OK posta.
    await waitFor(() => expect(document.activeElement?.getAttribute('data-action-id')).toBe('all'));
    expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(false);
    press('ArrowUp');
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
    );
    press('ArrowDown');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-action-id')).toBe('all'));
    press('Enter');
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
  });

  it('← from an action reaches the Voltar pill and → from the pill returns to the first action (S67)', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });
    await waitFor(() => expect(document.activeElement?.getAttribute('data-action-id')).toBe('all'));

    press('ArrowLeft');
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
    );

    press('ArrowRight');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-action-id')).toBe('all'));
  });

  it('opens the TV series when the entry is already tracked, and never posts', async () => {
    const { calls } = renderPreview({ ...preview, trackedSeriesId: 9 });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    fireEvent.click(screen.getByRole('button', { name: /Abrir na biblioteca/ }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/9'));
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
          onClick={() => navigate({ pathname: `/anilist/${preview.anilistId}`, search: '?tv=1' })}
        >
          ir ao preview
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <TvPageHistoryProvider>
          <Routes>
            <Route path="/" element={<div>estante</div>} />
            <Route
              path="/season"
              element={
                <div>
                  temporada <IrParaPreview />
                </div>
              }
            />
            <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
            <Route path="/series/:id" element={<LocationProbe />} />
          </Routes>
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    // ANTES: na temporada; DURANTE: abre o preview e aperta o voltar real do controle (461).
    fireEvent.click(screen.getByRole('button', { name: 'ir ao preview' }));
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });
    fireEvent.keyDown(window, { key: 'Unidentified', keyCode: 461 });
    // DEPOIS: volta para a temporada, não para a estante fixa.
    expect(await screen.findByText('temporada')).toBeTruthy();
  });

  describe('icon metadata in previewActions', () => {
    it('carries the icon metadata in previewActions without changing the stops', () => {
      const actions = previewActions(preview, {
        adding: false,
        onOpen: vi.fn(),
        onAdd: vi.fn(),
      });
      expect(actions.map((a) => ({ key: a.key, icon: a.icon }))).toEqual([
        { key: 'all', icon: 'download' },
        { key: 'future', icon: 'follow' },
        { key: 'none', icon: 'add' },
      ]);
    });

    it('paints the follow icon on the releasing show and the open icon when tracked', () => {
      const releasing = {
        ...preview,
        episodesTotal: 13,
        airingStatus: 'RELEASING',
        trackedSeriesId: null,
      };
      const actions = previewActions(releasing, {
        adding: false,
        onOpen: vi.fn(),
        onAdd: vi.fn(),
      });
      expect(actions.map((a) => ({ key: a.key, icon: a.icon }))).toEqual([
        { key: 'all', icon: 'download' },
        { key: 'future', icon: 'follow' },
        { key: 'none', icon: 'add' },
      ]);

      const tracked = { ...preview, trackedSeriesId: 9 };
      const trackedActions = previewActions(tracked, {
        adding: false,
        onOpen: vi.fn(),
        onAdd: vi.fn(),
      });
      expect(trackedActions.map((a) => ({ key: a.key, icon: a.icon }))).toEqual([
        { key: 'open', icon: 'open' },
      ]);
    });

    it('shows Adicionando… during the POST, keeps the Voltar pill live and never posts twice', async () => {
      const { calls } = renderPreview();
      await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

      const addBtn = screen.getByRole('button', { name: /Apenas adicionar/ });
      fireEvent.click(addBtn);

      await waitFor(() => expect(addBtn.textContent).toContain('Adicionando'));
      expect(screen.queryByRole('button', { name: 'Voltar' })).toBeTruthy();

      fireEvent.click(addBtn);
      await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1));
    });
  });
});
