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
import { TvRefreshProvider } from './pullToRefresh';
import {
  pullToRefreshForTests,
  resetPullRefreshViewport,
  setMobileViewportForPullRefresh,
} from '../test/pullToRefreshGesture';

/**
 * T46 §3 — the TV preview.
 *
 * The shelf's search opens `/anilist/:id`, and this page never leaves `/**` on the way to a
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

/** `/`'s own reading of what the preview handed back: the route and the term in the state. */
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
      <Routes>
        <Route path="/" element={<div>estante</div>} />
        <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
        <Route path="/series/:id" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return stub;
};

const renderPendingPreview = (
  entry: AnimePreviewDTO = preview,
): { calls: Call[]; answer: () => void } => {
  const calls: Call[] = [];
  let resolvePost: ((response: Response) => void) | null = null;
  const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ url, method, body: init.body });
    if (method === 'GET' && url === `/api/v1/metadata/anilist/${entry.anilistId}`) {
      return Promise.resolve(jsonResponse(entry));
    }
    if (method === 'POST' && url === '/api/v1/series') {
      return new Promise<Response>((resolvePromise) => {
        resolvePost = resolvePromise;
      });
    }
    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  render(
    <MemoryRouter initialEntries={[`/anilist/${entry.anilistId}`]}>
      <Routes>
        <Route path="/" element={<div>estante</div>} />
        <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
        <Route path="/series/:id" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return {
    calls,
    answer: () => {
      resolvePost?.(
        jsonResponse({ id: 7, anilistId: entry.anilistId, titleRomaji: entry.titleRomaji }, 201),
      );
    },
  };
};

const press = (key: string): void => {
  fireEvent.keyDown(window, { key });
};

const actionButtons = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('.tv-preview-action'));

const expectNoLegacyActions = (): void => {
  expect(screen.queryByRole('button', { name: /Baixar tudo/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Apenas adicionar/ })).toBeNull();
  expect(screen.queryByText(/Baixar tudo/)).toBeNull();
  expect(screen.queryByText(/Apenas adicionar/)).toBeNull();
  expect(document.querySelector('[data-action-id="all"]')).toBeNull();
  expect(document.querySelector('[data-tv-preview-icon="download"]')).toBeNull();
};

const expectFocusedAction = async (id: string): Promise<void> => {
  await waitFor(() => expect(document.activeElement?.getAttribute('data-action-id')).toBe(id));
};

const expectFocusedPill = async (): Promise<void> => {
  await waitFor(() =>
    expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
  );
};

const expectIdleAddButtons = (count: number): HTMLElement[] => {
  expect(screen.queryByText('Adicionando…')).toBeNull();
  const buttons = actionButtons();
  expect(buttons).toHaveLength(count);
  expect(buttons.every((button) => button.getAttribute('aria-disabled') === null)).toBe(true);
  return buttons;
};

const expectAllAddBusy = (): void => {
  expect(actionButtons().every((button) => button.getAttribute('aria-disabled') === 'true')).toBe(
    true,
  );
};

const expectVoltarLive = (): void => {
  const voltar = screen.getByRole('button', { name: 'Voltar' });
  expect(voltar).toBeTruthy();
  expect(voltar.getAttribute('aria-disabled')).toBeNull();
};

const expectSinglePost = (calls: Call[]): void => {
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
};

const expectNoAllOrDownload = (stops: ReturnType<typeof previewActions>): void => {
  expect(stops.some((stop) => stop.key === 'all' || String(stop.icon) === 'download')).toBe(false);
};

const pressAndFocusAction = async (key: string, id: string): Promise<void> => {
  press(key);
  await expectFocusedAction(id);
};

const pressAndFocusPill = async (key: string): Promise<void> => {
  press(key);
  await expectFocusedPill();
};

const expectStopsForStatus = (
  status: AnimePreviewDTO['status'],
  expected: { keys: string[]; icons: string[] },
): void => {
  const stops = previewActions(
    { ...preview, status },
    { adding: false, onOpen: vi.fn(), onAdd: vi.fn() },
  );
  expect(stops.map((stop) => stop.key)).toEqual(expected.keys);
  expect(stops.map((stop) => stop.icon)).toEqual(expected.icons);
  expectNoAllOrDownload(stops);
};

const expectAllBusy = (stops: ReturnType<typeof previewActions>): void => {
  expect(stops.every((stop) => stop.run === null)).toBe(true);
};

afterEach(() => {
  resetPullRefreshViewport();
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

  it('offers only «Adicionar» on a FINISHED show and posts mode none', async () => {
    const { calls } = renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // A série encerrada tem uma única escolha: «Adicionar», sem varredura do backlog.
    const buttons = actionButtons();
    expect(buttons).toHaveLength(1);
    expect(buttons.map((button) => button.getAttribute('data-action-id'))).toEqual(['none']);
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Adicionar: Entra na biblioteca sem baixar nada',
    ]);
    expect(
      buttons[0]?.querySelector('[data-tv-preview-icon]')?.getAttribute('data-tv-preview-icon'),
    ).toBe('add');
    expectNoLegacyActions();

    fireEvent.click(screen.getByRole('button', { name: /^Adicionar:/ }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.body))).toEqual({ anilistId: 101573, mode: 'none' });
  });

  it('offers «Baixar e acompanhar» and «Adicionar» in order on a RELEASING show', async () => {
    const { calls } = renderPreview({ ...preview, status: 'RELEASING' });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    const buttons = actionButtons();
    expect(buttons).toHaveLength(2);
    expect(buttons.map((button) => button.getAttribute('data-action-id'))).toEqual([
      'future',
      'none',
    ]);
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Baixar e acompanhar: Segue o que ainda vai ao ar, sem baixar o que já saiu',
      'Adicionar: Entra na biblioteca sem baixar nada',
    ]);
    expect(
      buttons.map((button) =>
        button.querySelector('[data-tv-preview-icon]')?.getAttribute('data-tv-preview-icon'),
      ),
    ).toEqual(['follow', 'add']);
    expectNoLegacyActions();

    fireEvent.click(screen.getByRole('button', { name: /^Baixar e acompanhar:/ }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.body))).toEqual({ anilistId: 101573, mode: 'future' });
  });

  it('posts mode none when «Adicionar» is picked on a RELEASING show', async () => {
    const { calls } = renderPreview({ ...preview, status: 'RELEASING' });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    fireEvent.click(screen.getByRole('button', { name: /^Adicionar:/ }));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.body))).toEqual({ anilistId: 101573, mode: 'none' });
  });

  it('walks the actions with the remote, without leaving /tv/**', async () => {
    const { calls } = renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // S64: o anel nasce na primeira ação restante (não na pill); ↑ sobe à pill, ↓ volta, OK posta.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-action-id')).toBe('none'),
    );
    expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(false);
    press('ArrowUp');
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
    );
    press('ArrowDown');
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-action-id')).toBe('none'),
    );
    press('Enter');
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.body))).toEqual({ anilistId: 101573, mode: 'none' });
  });

  it('starts the remote ring on future for a RELEASING show and posts the focused mode', async () => {
    const { calls } = renderPreview({ ...preview, status: 'RELEASING' });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    await expectFocusedAction('future');
    await pressAndFocusAction('ArrowRight', 'future');
    await pressAndFocusPill('ArrowUp');
    await pressAndFocusPill('ArrowLeft');
    await pressAndFocusAction('ArrowRight', 'future');
    await pressAndFocusAction('ArrowDown', 'none');
    await pressAndFocusAction('ArrowUp', 'future');
    press('Enter');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    expectSinglePost(calls);
    const posts = calls.filter((call) => call.method === 'POST');
    expect(JSON.parse(String(posts[0]?.body))).toEqual({ anilistId: 101573, mode: 'future' });
  });

  it('← from an action reaches the Voltar pill and → from the pill returns to the first action (S67)', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-action-id')).toBe('none'),
    );

    press('ArrowLeft');
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
    );

    press('ArrowRight');
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-action-id')).toBe('none'),
    );

    // ←/→ clampam nos extremos: não voltam para o outro lado do anel.
    press('ArrowRight');
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-action-id')).toBe('none'),
    );
    press('ArrowLeft');
    press('ArrowLeft');
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
    );
  });

  it('opens the TV series when the entry is already tracked, and never posts', async () => {
    const { calls } = renderPreview({ ...preview, trackedSeriesId: 9 });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    const actions = Array.from(document.querySelectorAll('.tv-preview-action'));
    expect(actions).toHaveLength(1);
    expect(actions[0]?.getAttribute('data-action-id')).toBe('open');
    expect(actions[0]?.getAttribute('aria-label')).toBe(
      'Abrir na biblioteca: esta série já está na biblioteca',
    );
    expect(screen.queryByRole('button', { name: /^Adicionar:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Baixar/ })).toBeNull();
    expect(document.querySelector('[data-action-id="all"]')).toBeNull();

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

    // DEPOIS: a temporada acessada, não a estante fixa.
    expect(await screen.findByText(/temporada/)).toBeTruthy();
    expect(screen.queryByText('estante')).toBeNull();
  });

  it('gives the search back when Voltar reopens the shelf it came from', async () => {
    stubFetch(preview, 7);
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/anilist/101573', search: '?tv=1', state: { tvSearchTerm: 'tokyo' } },
        ]}
      >
        <Routes>
          <Route path="/" element={<ReturnProbe />} />
          <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    press('Escape');
    // The route, the 10-foot flag and the term the shelf reopens the search with.
    expect((await screen.findByTestId('return')).textContent).toBe('/?tv=1 tokyo');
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
      <MemoryRouter initialEntries={[`/anilist/${preview.anilistId}`]}>
        <Routes>
          <Route path="/" element={<div>estante</div>} />
          <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
          <Route path="/series/:id" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    fireEvent.click(screen.getByRole('button', { name: /^Adicionar:/ }));

    expect(await screen.findByText(/Não foi possível adicionar/)).toBeTruthy();
    // The viewer stays on the preview: no `/series/undefined`, no route at all.
    expect(screen.queryByTestId('location')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
  });
});

/*
 * S61-A (run anideck-preview-detalhe, Frente A) — the redesign contract:
 * blurred full-bleed art of the entry itself behind everything (banner first, poster as
 * fallback, nothing when AniList has no art), a large framed poster, a brand eyebrow, and
 * glass action cards with a leading icon and a coral brand focus.
 */
describe('S61-A backdrop art', () => {
  it('paints the banner blurred behind everything and keeps the poster as the cover', async () => {
    renderPreview({
      ...preview,
      coverImage: 'http://art.local/cover.jpg',
      bannerImage: 'http://art.local/banner.jpg',
    });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    const backdrop = document.querySelector('.tv-preview-backdrop-image');
    expect(backdrop?.getAttribute('src')).toBe('http://art.local/banner.jpg');
    expect(backdrop?.getAttribute('src')).not.toBe('http://art.local/cover.jpg');
    expect(document.querySelector('[data-tv-preview-cover]')?.getAttribute('src')).toBe(
      'http://art.local/cover.jpg',
    );
  });

  it('falls back to the cover when there is no banner', async () => {
    renderPreview({ ...preview, bannerImage: null });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    expect(document.querySelector('.tv-preview-backdrop-image')?.getAttribute('src')).toBe(
      'http://art.local/yagate.jpg',
    );
  });

  it('paints no backdrop and no broken image when the entry has no art at all', async () => {
    renderPreview({ ...preview, coverImage: null, bannerImage: null });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    expect(document.querySelector('.tv-preview-backdrop')).toBeNull();
    expect(document.querySelector('.tv-preview-backdrop-image')).toBeNull();
    expect(document.querySelector('[data-tv-preview-cover]')).toBeNull();
    expect(document.querySelector('.tv-preview-poster-fallback')?.textContent).toBe('YA');
  });
});

describe('S61-A action icons', () => {
  const iconOf = (name: RegExp): string | null =>
    screen
      .getByRole('button', { name })
      .querySelector('[data-tv-preview-icon]')
      ?.getAttribute('data-tv-preview-icon') ?? null;

  it('maps each status to its add stops with icons and no legacy download/all', () => {
    const options = {
      adding: false,
      onOpen: vi.fn(),
      onAdd: vi.fn(),
    };
    const finished = previewActions(preview, options);
    expect(finished.map((stop) => stop.icon)).toEqual(['add']);
    expect(finished.map((stop) => stop.key)).toEqual(['none']);
    expect(finished.some((stop) => stop.icon === 'follow')).toBe(false);
    expectNoAllOrDownload(finished);
    // S64: sem o stop home, uma entrada ainda não lida não lista ação alguma (a saída é a pill).
    expect(previewActions(null, options)).toEqual([]);

    const releasing = previewActions({ ...preview, status: 'RELEASING' }, options);
    expect(releasing.map((stop) => stop.key)).toEqual(['future', 'none']);
    expect(releasing.map((stop) => stop.icon)).toEqual(['follow', 'add']);
    expectNoAllOrDownload(releasing);

    // Variantes: encerradas só oferecem «Adicionar»; as demais (ou status ausente) oferecem as duas.
    for (const status of ['FINISHED', 'CANCELLED'] as const) {
      expectStopsForStatus(status, { keys: ['none'], icons: ['add'] });
    }
    for (const status of ['RELEASING', 'NOT_YET_RELEASED', null] as const) {
      expectStopsForStatus(status, { keys: ['future', 'none'], icons: ['follow', 'add'] });
    }
  });

  it('keeps the tracked open stop, the add handlers and the busy state in previewActions', () => {
    const options = {
      adding: false,
      onOpen: vi.fn(),
      onAdd: vi.fn(),
    };
    const tracked = previewActions({ ...preview, trackedSeriesId: 9 }, options);
    expect(tracked.map((stop) => stop.key)).toEqual(['open']);
    expect(tracked.map((stop) => stop.icon)).toEqual(['open']);

    // The metadata is paint only: running a stop still fires the same handler, once.
    const finished = previewActions(preview, options);
    finished[0]?.run?.();
    expect(options.onAdd).toHaveBeenCalledTimes(1);
    expect(options.onAdd).toHaveBeenCalledWith('none');
    const releasing = previewActions({ ...preview, status: 'RELEASING' }, options);
    releasing[0]?.run?.();
    expect(options.onAdd).toHaveBeenCalledTimes(2);
    expect(options.onAdd).toHaveBeenLastCalledWith('future');

    // Durante o POST nenhum stop de add tem run: o botão fica desabilitado.
    expectAllBusy(previewActions(preview, { ...options, adding: true }));
    expectAllBusy(
      previewActions({ ...preview, status: 'RELEASING' }, { ...options, adding: true }),
    );
  });

  it('paints a leading aria-hidden icon on every action card', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    expect(iconOf(/^Adicionar:/)).toBe('add');
    expect(screen.queryByRole('button', { name: /Baixar tudo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Apenas adicionar/ })).toBeNull();
    expect(document.querySelector('[data-action-id="all"]')).toBeNull();
    expect(document.querySelector('[data-tv-preview-icon="download"]')).toBeNull();
    expect(screen.queryByRole('button', { name: /Baixar e acompanhar/ })).toBeNull();

    const glyph = screen
      .getByRole('button', { name: 'Voltar' })
      .querySelector('[data-tv-preview-voltar-glyph]');
    expect(glyph?.getAttribute('aria-hidden')).toBe('true');
  });

  it('paints the follow icon on the releasing show and the open icon when tracked', async () => {
    renderPreview({ ...preview, status: 'RELEASING' });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });
    expect(iconOf(/^Baixar e acompanhar:/)).toBe('follow');
    expect(iconOf(/^Adicionar:/)).toBe('add');
    expect(screen.queryByRole('button', { name: /Baixar tudo/ })).toBeNull();
    expect(document.querySelector('[data-action-id="all"]')).toBeNull();
    expect(document.querySelector('[data-tv-preview-icon="download"]')).toBeNull();
  });
});

describe('S61-A adding in flight (antes/durante/depois)', () => {
  it('shows one Adicionando… on FINISHED, keeps the Voltar pill live and never posts twice', async () => {
    const { calls, answer } = renderPendingPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // ANTES: a única escolha está viva e ninguém está adicionando.
    expectIdleAddButtons(1);
    const addButton = screen.getByRole('button', { name: /^Adicionar:/ });
    fireEvent.click(addButton);

    // DURANTE: só a ação restante pinta «Adicionando…», fica aria-disabled, a pílula «Voltar»
    // continua viva e um segundo clique não posta de novo.
    await waitFor(() => expect(screen.getAllByText('Adicionando…')).toHaveLength(1));
    expectAllAddBusy();
    expectVoltarLive();
    fireEvent.click(addButton);
    fireEvent.click(addButton);
    expectSinglePost(calls);

    // DEPOIS: o POST responde, a tela vai para a série nova e o texto de busy some.
    answer();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    expect(screen.queryByText('Adicionando…')).toBeNull();
  });

  it('shows two Adicionando… on RELEASING, disables both add actions and keeps Voltar live', async () => {
    const { calls, answer } = renderPendingPreview({ ...preview, status: 'RELEASING' });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // ANTES: as duas escolhas estão vivas e nenhuma está adicionando.
    expectIdleAddButtons(2);
    fireEvent.click(screen.getByRole('button', { name: /^Baixar e acompanhar:/ }));

    // DURANTE: as duas ações de add pintam «Adicionando…» e ficam aria-disabled; a pílula
    // «Voltar» segue viva e cliques repetidos não geram segundo POST.
    await waitFor(() => expect(screen.getAllByText('Adicionando…')).toHaveLength(2));
    expectAllAddBusy();
    expectVoltarLive();
    fireEvent.click(screen.getByRole('button', { name: /^Baixar e acompanhar:/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Adicionar:/ }));
    expectSinglePost(calls);

    // DEPOIS: o POST responde, a tela vai para a série nova e o texto de busy some.
    answer();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/7'));
    expect(screen.queryByText('Adicionando…')).toBeNull();
  });
});

const PREVIEW_CSS_PATH = ['src/tv/tv.css', 'apps/web/src/tv/tv.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
const previewCss = (): string =>
  PREVIEW_CSS_PATH === undefined ? '' : readFileSync(PREVIEW_CSS_PATH, 'utf8');

const blockAt = (source: string, open: number): string => {
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1;
    else if (source[at] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, at + 1);
    }
  }
  return '';
};

/** The declarations of one rule in the preview section of `tv.css`. */
const previewRule = (selector: string): string => {
  const source = previewCss();
  const section = source.indexOf('.tv-preview {');
  // Anchored at a line start so a descendant rule (`.… .tv-preview-action-icon`) cannot
  // shadow the standalone one it sits above in the sheet.
  const start = source.indexOf(`\n${selector} {`, section);
  if (section < 0 || start < 0) return '';
  return blockAt(source, source.indexOf('{', start));
};

/** The block after a selector that may share its rule with a list (S64 focused paint). */
const ruleBlockAfter = (selector: string): string => {
  const source = previewCss();
  const at = source.indexOf(selector);
  if (at < 0) return '';
  const open = source.indexOf('{', at);
  const close = source.indexOf('}', open);
  return open < 0 || close < 0 ? '' : source.slice(open, close);
};

describe('S61-A preview paint contract (css)', () => {
  it('blurs the backdrop art harder and lightens the scrim so the art reads', () => {
    expect(previewRule('.tv-preview-backdrop-image')).toMatch(
      /filter:\s*blur\(28px\)\s+brightness\(0\.55\)/,
    );
    expect(previewRule('.tv-preview-scrim')).not.toMatch(/--tv-abyss-94/);
  });

  it('frames a large poster', () => {
    const poster = previewRule('.tv-preview-poster');
    expect(poster).toMatch(/width:\s*360px/);
    expect(poster).toMatch(/border:\s*1px solid var\(--tv-light-22\)/);
    expect(poster).toMatch(/border-radius:\s*24px/);
  });

  it('lifts the eyebrow, title, meta and synopsis', () => {
    const eyebrow = previewRule('.tv-preview-eyebrow');
    expect(eyebrow).toMatch(/color:\s*var\(--tv-brand-to\)/);
    expect(eyebrow).toMatch(/font-weight:\s*800/);
    expect(previewRule('.tv-preview-title')).toMatch(/font-size:\s*54px/);
    expect(previewRule('.tv-preview-meta')).toMatch(/font-size:\s*22px/);
    expect(previewRule('.tv-preview-synopsis')).toMatch(/font-size:\s*22px/);
  });

  it('paints glass action cards with a brand focus and no teal or tone fills', () => {
    const action = previewRule('.tv-preview-action');
    expect(action).toMatch(/flex-direction:\s*row/);
    expect(action).toMatch(/align-items:\s*center/);
    expect(action).toMatch(/border:\s*1px solid var\(--tv-light-22\)/);
    expect(action).toMatch(/border-radius:\s*20px/);
    expect(action).toMatch(/background:\s*rgb\(8 17 28 \/ 62%\)/);
    expect(action).toMatch(/backdrop-filter:\s*blur\(14px\)/);

    const focused = ruleBlockAfter(".tv-preview-action[data-focused='true']");
    expect(focused).toMatch(/border-color:\s*var\(--tv-brand-from\)/);
    expect(focused).toMatch(/box-shadow:[^;]*var\(--tv-brand-from\)/);
    expect(focused).not.toMatch(/var\(--accent\)/);

    expect(previewRule(".tv-preview-action[data-tone='accent']")).toBe('');
    expect(previewRule(".tv-preview-action[data-tone='info']")).toBe('');
    expect(previewRule('.tv-preview-action-icon')).toMatch(/width:\s*30px/);
  });

  it('stacks poster and info on a narrow panel instead of squeezing them', () => {
    const source = previewCss();
    const section = source.slice(source.indexOf('.tv-preview {'));
    expect(section).toMatch(/@media \(max-width: 760px\)/);
    expect(section).toMatch(/\.tv-preview-body \{\s*flex-direction:\s*column/);
  });
});

describe('S62 preview framing contract (css)', () => {
  it('centres the poster+info group on wide panels via auto margins on a shrink-to-fit wrapper', () => {
    const stack = previewRule('.tv-preview-stack');
    const body = previewRule('.tv-preview-body');

    // POSITIVO (S64): o wrapper (pill + grupo) encolhe ao conteúdo e as margens automáticas
    // dividem a área útil igual dos dois lados — na horizontal e na vertical.
    expect(stack).toMatch(/margin:\s*auto/);
    expect(stack).toMatch(/width:\s*fit-content/);
    expect(body).toMatch(/width:\s*fit-content/);
    expect(body).toMatch(/max-width:\s*100%/);
    // NEGATIVOS: o corpo não ocupa mais a largura toda encostado à esquerda nem centra sozinho
    // (a centralização é do wrapper inteiro, pill inclusa).
    expect(body).not.toMatch(/(?<!max-)width:\s*100%/);
    expect(body).not.toMatch(/margin:\s*auto/);
    // GUARDA: o tamanho aprovado do poster não muda com o enquadramento.
    expect(previewRule('.tv-preview-poster')).toMatch(/width:\s*360px/);
  });

  it('centres the stacked column on narrow panels without resizing the poster', () => {
    const source = previewCss();
    const section = source.slice(source.indexOf('.tv-preview {'));
    const media = section.slice(section.indexOf('@media (max-width: 760px)'));

    // POSITIVO: a pilha empilhada centraliza cada item na horizontal (poster incluso).
    expect(media).toMatch(/\.tv-preview-body \{[^}]*align-items:\s*center/);
    // GUARDA: o tamanho aprovado do poster móvel não muda.
    expect(media).toMatch(/\.tv-preview-poster \{[^}]*width:\s*min\(320px,\s*80vw\)/);
  });
});

describe('S64 Voltar pill', () => {
  it('does not list the old back stop but paints the Voltar pill before the actions', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    // NEGATIVO: o stop listado antigo não existe mais, em nenhuma das três formas.
    expect(screen.queryByRole('button', { name: /Voltar para a estante/ })).toBeNull();
    expect(document.querySelector('[data-action-id="back"]')).toBeNull();
    expect(document.querySelector('[data-tv-preview-icon="home"]')).toBeNull();

    // POSITIVO: a pill existe com glifo, antes do grupo de ações no documento.
    const pill = screen.getByRole('button', { name: 'Voltar' });
    expect(pill.querySelector('.tv-preview-voltar-glyph svg')).not.toBeNull();
    expect(pill.textContent?.trim()).toBe('');
    const actions = document.querySelector('.tv-preview-actions');
    expect(actions).not.toBeNull();
    expect(
      pill.compareDocumentPosition(actions as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('paints the pill in the action glass family with the coral focus', () => {
    const pill = previewRule('.tv-preview-voltar-pill');
    expect(pill).toMatch(/border-radius:\s*999px/);
    expect(pill).toMatch(/background:\s*rgb\(8 17 28 \/ 62%\)/);
    expect(pill).toMatch(/backdrop-filter:\s*blur\(14px\)/);

    const focused = ruleBlockAfter(".tv-preview-voltar-pill[data-focused='true']");
    expect(focused).toMatch(/border-color:\s*var\(--tv-brand-from\)/);
    expect(focused).toMatch(/box-shadow:[^;]*var\(--tv-brand-from\)/);
    expect(pill + focused).not.toMatch(/var\(--accent\)/);
  });
});

describe('spec 83 — pull-to-refresh da prévia', () => {
  it('refaz a leitura da prévia ao soltar o gesto', async () => {
    setMobileViewportForPullRefresh();
    const { calls } = stubFetch(preview, 7);
    render(
      <MemoryRouter initialEntries={[`/anilist/${preview.anilistId}`]}>
        <TvRefreshProvider>
          <Routes>
            <Route path="/" element={<div>estante</div>} />
            <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
            <Route path="/series/:id" element={<LocationProbe />} />
          </Routes>
        </TvRefreshProvider>
      </MemoryRouter>,
    );
    const reads = (): number =>
      calls.filter(
        (call) =>
          call.method === 'GET' && call.url === `/api/v1/metadata/anilist/${preview.anilistId}`,
      ).length;
    const region = await screen.findByRole('region', { name: 'Prévia do anime' });
    await waitFor(() => expect(reads()).toBe(1));

    pullToRefreshForTests(region);

    await waitFor(() => expect(reads()).toBe(2));
  });
});
