import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnimePreviewDTO } from '../api/types';
import { previewActions } from '../pages/components/anime-preview/actions';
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

  it('carries the icon metadata in previewActions without changing the stops', () => {
    const options = {
      adding: false,
      onLeave: vi.fn(),
      onOpen: vi.fn(),
      onAdd: vi.fn(),
    };
    const finished = previewActions(preview, options);
    expect(finished.map((stop) => stop.icon)).toEqual(['home', 'download', 'add']);
    expect(finished.map((stop) => stop.key)).toEqual(['back', 'all', 'none']);
    expect(finished.some((stop) => stop.icon === 'follow')).toBe(false);

    const releasing = previewActions({ ...preview, status: 'RELEASING' }, options);
    expect(releasing.map((stop) => stop.icon)).toEqual(['home', 'download', 'follow', 'add']);

    const tracked = previewActions({ ...preview, trackedSeriesId: 9 }, options);
    expect(tracked.map((stop) => stop.icon)).toEqual(['home', 'open']);

    // The metadata is paint only: running a stop still fires the same handler, once.
    finished[2]?.run?.();
    expect(options.onAdd).toHaveBeenCalledTimes(1);
    expect(options.onAdd).toHaveBeenCalledWith('none');
  });

  it('paints a leading aria-hidden icon on every action card', async () => {
    renderPreview();
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });

    expect(iconOf(/Voltar para a estante/)).toBe('home');
    expect(iconOf(/Baixar tudo/)).toBe('download');
    expect(iconOf(/Apenas adicionar/)).toBe('add');
    expect(screen.queryByRole('button', { name: /Baixar e acompanhar/ })).toBeNull();

    const icon = screen
      .getByRole('button', { name: /Voltar para a estante/ })
      .querySelector('[data-tv-preview-icon] svg');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
  });

  it('paints the follow icon on the releasing show and the open icon when tracked', async () => {
    renderPreview({ ...preview, status: 'RELEASING' });
    await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' });
    expect(iconOf(/Baixar e acompanhar/)).toBe('follow');
    expect(iconOf(/Apenas adicionar/)).toBe('add');
  });
});

describe('S61-A adding in flight (antes/durante/depois)', () => {
  it('shows Adicionando… during the POST, keeps back live and never posts twice', async () => {
    const pendingPost: { resolve: ((response: Response) => void) | null } = { resolve: null };
    const calls: Call[] = [];
    const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = (init.method ?? 'GET').toUpperCase();
      calls.push({ url, method, body: init.body });
      if (method === 'GET') return Promise.resolve(jsonResponse(preview));
      return new Promise<Response>((resolvePromise) => {
        pendingPost.resolve = resolvePromise;
      });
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

    // ANTES: the three choices are live and none of them is already adding.
    expect(screen.queryByText('Adicionando…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Apenas adicionar/ }));

    // DURANTE: the add modes paint themselves busy, back stays live, and a second
    // press on an add mode does not post a second time.
    await waitFor(() => expect(screen.getAllByText('Adicionando…')).toHaveLength(2));
    expect(screen.getByRole('button', { name: /Voltar para a estante/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Apenas adicionar/ }));
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);

    // DEPOIS: the POST answers and the screen lands on the new series, busy text gone.
    pendingPost.resolve?.(
      jsonResponse({ id: 7, anilistId: preview.anilistId, titleRomaji: preview.titleRomaji }, 201),
    );
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv/series/7'));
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

    const focused = previewRule(".tv-preview-action[data-focused='true']");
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
  it('centres the poster+info group on wide panels via auto margins on a shrink-to-fit body', () => {
    const body = previewRule('.tv-preview-body');

    // POSITIVO: o corpo encolhe ao grupo e as margens automáticas dividem a área útil igual
    // dos dois lados — na horizontal e na vertical, dentro do contêiner flex do preview.
    expect(body).toMatch(/margin:\s*auto/);
    expect(body).toMatch(/width:\s*fit-content/);
    expect(body).toMatch(/max-width:\s*100%/);
    // NEGATIVO: o corpo não ocupa mais a largura toda encostado à esquerda.
    expect(body).not.toMatch(/(?<!max-)width:\s*100%/);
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
