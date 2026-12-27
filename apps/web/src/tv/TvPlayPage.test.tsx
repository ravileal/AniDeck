import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { PlaybackDTO } from '../api/types';
import { mountPlayer } from '../player/playerMount';
import type { PlayerHandle } from '../player/playerMount';
import { PLAYER_UNREACHABLE_MESSAGE } from '../player/playerLoad';
import { reportProgress } from '../player/progressReport';
import { TvPlayPage } from './TvPlayPage';
import type { TvEpisode, TvSeriesDetail } from './tvSeriesApi';
import { readTvPlayState, tvPlayState } from './tvPlayState';
import type { TvPlayState } from './tvPlayState';
import { useTvPlayMount } from './useTvPlayMount';

/**
 * T38 acceptance for `/play`: the player mounted *inside* the app — plus T40 §2, which is about
 * what the host *asks* the library for: TV mode (no fullscreen, no (x)) and a real "Próximo
 * episódio" pill.
 *
 * Four things are the whole route, and each one is a bug if it goes the other way:
 *
 * 1. **it mounts the library** with the pair the api answered (`baseUrl`, `token` — kept apart) and
 *    the target derived from the playback, once, and destroys it on the way out;
 * 2. **keys are routed, not shared**: a press goes to `handleKey`, and only a consumed one is
 *    swallowed — a bubble listener registered by anyone else never sees it;
 * 3. **`onClose` is a route**: Esc/461 lands on `/series/:id`, with the series id the answer
 *    carried, and never on a black screen;
 * 4. **`onReport` is the existing progress route**, POSTed from this origin with `X-Player-Token`.
 *
 * The library itself is the recorder in `src/test/fakePlayer.ts`; the real one needs `MediaSource`.
 */
vi.mock('../player/playerMount', async () => {
  const fake = await import('../test/fakePlayer');
  // A spy around the recorder: one test can make the library throw without changing every other
  // mount in this file. The recorder itself still owns `playerMounts`.
  return { ...fake, mountPlayer: vi.fn(fake.mountPlayer) };
});

import { lastPlayerMount, playerMounts, resetPlayerMounts } from '../test/fakePlayer';
import type { PlayerMountRecord } from '../test/fakePlayer';

const HASH = '0123456789abcdef0123456789abcdef01234567';
const NEXT_HASH = 'fedcba9876543210fedcba9876543210fedcba98';

const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 1,
  title: 'Tokyo Revengers · E06',
  hls_url: null,
  subtitle: { state: 'live', source: 'none', translated: false, track: null },
  playerUrl: 'http://player.local:8498?token=sekret&hash=' + HASH,
  playerBaseUrl: 'http://player.local:8498',
  playerToken: 'sekret',
  ...overrides,
});

const episode = (number: number, id: number): TvEpisode => ({
  id,
  seriesId: 2,
  season: 4,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: true,
  watched: false,
  aired: true,
  file: null,
  status: 'imported',
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
});

const series = (episodes: TvEpisode[] = [episode(6, 19), episode(7, 20)]): TvSeriesDetail => ({
  id: 2,
  anilistId: 178083,
  malId: 59088,
  titleRomaji: 'Tokyo Revengers',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: null,
  season: 4,
  rootFolder: '/animes/Tokyo Revengers',
  monitored: true,
  autoDownload: true,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  descriptionPt: null,
  genres: [],
  studios: [],
  averageScore: null,
  description: null,
  createdAt: '2026-11-07T22:28:08.956Z',
  relations: [],
  episodes,
});

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown as Response;

/**
 * The two reads the route makes before it can mount the player: the series (to find the next
 * episode) and that episode's playback. Everything else fails loudly, so a stray request is never
 * silent.
 */
const stubApi = (
  options: {
    next?: PlaybackDTO | null;
    series?: TvSeriesDetail;
    /** `false` simulates a player origin the browser cannot reach (the TV's `player.localhost`). */
    playerReachable?: boolean;
  } = {},
): void => {
  const next =
    options.next === undefined ? playback({ hash: NEXT_HASH, file_index: 0 }) : options.next;
  const reachable = options.playerReachable !== false;
  const body = options.series ?? series();
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/health')) {
      return reachable
        ? Promise.resolve(jsonResponse({ ok: true }))
        : Promise.reject(new TypeError('Failed to fetch'));
    }
    if (url === '/api/v1/series/2') return Promise.resolve(jsonResponse(body));
    if (url === '/api/v1/episodes/20/playback') {
      return Promise.resolve(next === null ? jsonResponse({ mode: 'none' }) : jsonResponse(next));
    }
    if (url.includes('/api/v1/episodes/19/progress')) {
      return Promise.resolve({ ok: true, status: 204 } as unknown as Response);
    }
    return Promise.reject(new Error(`unexpected request: ${url}`));
  });
  vi.stubGlobal('fetch', mock);
};

const playState = (overrides: Partial<TvPlayState> = {}): TvPlayState =>
  tvPlayState({
    playback: playback(),
    title: { episode: 'T4 · EP06', series: 'Tokyo Revengers' },
    seriesId: 2,
    episodeId: 19,
    ...overrides,
  });

/** What the player route lands on when it closes. */
function SeriesProbe(): ReactElement {
  const location = useLocation();
  return <div data-testid="series-route">{location.pathname}</div>;
}

/** What `/` (the shelf) lands on, for the answer with no series. */
function ShelfProbe(): ReactElement {
  return <div data-testid="shelf-route">estante</div>;
}

const renderPlay = (state: unknown = playState()): void => {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/play', state }]}>
      <Routes>
        <Route path="/play" element={<TvPlayPage />} />
        <Route path="/series/:id" element={<SeriesProbe />} />
        <Route path="/" element={<ShelfProbe />} />
      </Routes>
    </MemoryRouter>,
  );
};

const mounted = async (): Promise<PlayerMountRecord> => {
  await waitFor(() => expect(lastPlayerMount()).not.toBeNull());
  const call = lastPlayerMount();
  if (call === null) throw new Error('the player was never mounted');
  return call;
};

/** One remote press, as the browser delivers it. */
const press = (key: string, keyCode?: number): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  if (keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: keyCode });
  window.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  resetPlayerMounts();
  vi.restoreAllMocks();
  // Both destination routes of the player, and the two reads that decide "is there a next episode".
  stubApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const doc = document as unknown as Record<string, unknown>;
  delete proto.requestFullscreen;
  delete proto.webkitRequestFullscreen;
  delete doc.exitFullscreen;
  delete doc.webkitExitFullscreen;
  delete doc.fullscreenElement;
  delete doc.webkitFullscreenElement;
});

describe('/play — mounting the library', () => {
  it('mounts once with the base, the token and the torrent target of the answer', async () => {
    renderPlay();

    const mount = await mounted();
    expect(mount.container.isConnected).toBe(true);
    expect(mount.options.baseUrl).toBe('http://player.local:8498');
    expect(mount.options.token).toBe('sekret');
    expect(mount.options.target).toEqual({ kind: 'torrent', hash: HASH, index: 1 });
    expect(mount.options.autoplay).toBe(true);
    // 0.3.12 has no subtitle option: the library reads the track list of the file and confirms the
    // choice itself. The route's verdict (`playback.subtitle`) is data, not a mount option.
    expect('translate' in mount.options).toBe(false);
    // 0.4.0 paints the host's label as the hierarchy it was given, episode first (T55): the two
    // halves travel as a pair, so the bar never has to guess where the episode ends.
    expect(mount.options.title).toEqual({ episode: 'T4 · EP06', series: 'Tokyo Revengers' });
    // No frame anywhere: the library paints into this app's own document.
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('mounts a library file as a local target, from the ref the api put in the deep link', async () => {
    const ref = Buffer.from('/animes/Tokyo Revengers/S04E06.mkv', 'utf8').toString('base64url');
    renderPlay(
      playState({
        playback: playback({
          hash: null,
          file_index: null,
          hls_url: `http://player.local:8498/hls/local/${ref}/master.m3u8?token=sekret`,
          playerUrl: `http://player.local:8498?token=sekret&local=${ref}&autoplay=1`,
        }),
      }),
    );

    const mount = await mounted();
    expect(mount.options.target).toEqual({ kind: 'local', ref });
  });

  it('destroys the player when the route goes away', async () => {
    const view = render(
      <MemoryRouter initialEntries={[{ pathname: '/play', state: playState() }]}>
        <Routes>
          <Route path="/play" element={<TvPlayPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await mounted();

    view.unmount();

    expect(lastPlayerMount()?.destroyed).toBe(true);
  });

  it('refuses a state it cannot mount, with a sentence and a way out', async () => {
    renderPlay(null);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(lastPlayerMount()).toBeNull();
    /*
     * A route with no answer has no series behind it, so the way out says «Voltar» and lands on the
     * shelf (run anime-tracker-ui-v6, defeito 10) — «Voltar para a série» named a destination the
     * state never had.
     */
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Voltar para a série' })).toBeNull();
  });
});

describe('/play — the remote', () => {
  it('hands every key to the player and swallows only the ones it consumed', async () => {
    renderPlay();
    const mount = await mounted();

    // Nobody else's bubble listener sees a consumed press: one press is one action.
    const seen: string[] = [];
    const spy = (event: KeyboardEvent): void => {
      seen.push(event.key);
    };
    window.addEventListener('keydown', spy);

    const seek = press('ArrowRight');
    expect(mount.keys).toEqual(['ArrowRight']);
    expect(seek.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);

    // A key the player does not own keeps travelling: the host must not swallow the browser's.
    mount.consume = () => false;
    const other = press('ArrowUp');
    expect(mount.keys).toEqual(['ArrowRight', 'ArrowUp']);
    expect(other.defaultPrevented).toBe(false);
    expect(seen).toEqual(['ArrowUp']);

    window.removeEventListener('keydown', spy);
  });

  it('translates the webOS back key (461) into Escape for the player', async () => {
    renderPlay();
    const mount = await mounted();

    press('Unidentified', 461);

    expect(mount.keys).toEqual(['Escape']);
  });
});

describe('/play — the way out', () => {
  it('goes back to the series on Escape, as a route', async () => {
    renderPlay();
    const mount = await mounted();

    press('Escape');

    // The fake answers `Escape` the way the library documents: it calls `onClose`.
    expect(mount.keys).toEqual(['Escape']);
    const landed = await screen.findByTestId('series-route');
    expect(landed.textContent).toBe('/series/2');
  });

  it('goes back to the series on the webOS back key too', async () => {
    renderPlay();
    await mounted();

    press('Unidentified', 461);

    expect((await screen.findByTestId('series-route')).textContent).toBe('/series/2');
  });

  it('falls back to the shelf when the answer carries no series', async () => {
    renderPlay(playState({ seriesId: null }));
    await mounted();

    press('Escape');

    expect(await screen.findByTestId('shelf-route')).toBeTruthy();
  });

  it('paints no way-out button: Voltar is the exit, and it is not a ring stop', async () => {
    renderPlay();
    await mounted();

    // The TV route owns no corner control at all. An invisible button that still takes focus would
    // be worse than the one it replaces, so the assertion is about the DOM, not about paint.
    expect(screen.queryByRole('button', { name: 'Sair do player' })).toBeNull();
    expect(document.querySelector('#tv-play-exit')).toBeNull();
  });
});

/**
 * Defeito 10 (run anime-tracker-ui-v6): o Voltar devolve o viewer à tela de **origem**. O estado da
 * rota carrega `returnTo` — `/` quando o play nasceu na home, `/series/:id` quando nasceu na
 * página do anime — e o `readTvPlayState` sanea o campo: um estado sem ele (deep link, reload) ou
 * com um destino inventado cai no fallback seguro.
 */
describe('/play — a origem do play (run anime-tracker-ui-v6, defeito 10)', () => {
  it('HOME → play → Escape → /tv, e nunca a página da série', async () => {
    renderPlay(playState({ returnTo: '/' }));
    await mounted();

    press('Escape');

    expect(await screen.findByTestId('shelf-route')).toBeTruthy();
    expect(screen.queryByTestId('series-route')).toBeNull();
  });

  it('SÉRIE → play → Escape → /series/2, e nunca a home', async () => {
    renderPlay(playState({ returnTo: '/series/2' }));
    await mounted();

    press('Escape');

    expect((await screen.findByTestId('series-route')).textContent).toBe('/series/2');
    expect(screen.queryByTestId('shelf-route')).toBeNull();
  });

  it('o estado carrega a origem, e o sem origem cai no fallback seguro', () => {
    expect(readTvPlayState(playState({ returnTo: '/' }))?.returnTo).toBe('/');
    expect(readTvPlayState(playState({ returnTo: '/series/2' }))?.returnTo).toBe('/series/2');
    // Um estado antigo (reload, deep link) não tem o campo: série quando há seriesId, senão /tv.
    expect(readTvPlayState({ ...playState(), returnTo: undefined })?.returnTo).toBe('/series/2');
    expect(
      readTvPlayState({ ...playState({ seriesId: null }), returnTo: undefined })?.returnTo,
    ).toBe('/');
  });

  it('destino inventado não vira rota: volta ao fallback do seriesId', () => {
    expect(readTvPlayState({ ...playState(), returnTo: 'https://evil.example/x' })?.returnTo).toBe(
      '/series/2',
    );
    // Outra série também é inválida: a origem é a série que tocou.
    expect(readTvPlayState({ ...playState(), returnTo: '/series/99' })?.returnTo).toBe('/series/2');
  });

  it('o aviso sem destino de série diz «Voltar», não «Voltar para a série»', async () => {
    // Um estado que não monta (deep link): o aviso pinta o caminho de saída, e o rótulo segue a origem.
    renderPlay(null);
    const back = await screen.findByRole('button', { name: 'Voltar' });
    expect(back).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Voltar para a série' })).toBeNull();
  });
});

describe('/play — progress', () => {
  it('writes the player report to the episode progress route, with the token', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      // The route's own reads (the next-episode lookup) answer too; only the report is asserted.
      if (url === '/api/v1/series/2') return Promise.resolve(jsonResponse(series()));
      if (url === '/api/v1/episodes/20/playback') return Promise.resolve(jsonResponse(playback()));
      if (url.endsWith('/api/health')) return Promise.resolve(jsonResponse({ ok: true }));
      if (url.includes('/api/v1/episodes/19/progress')) {
        return Promise.resolve({ ok: true, status: 204 } as unknown as Response);
      }
      return Promise.reject(new Error(`unexpected request: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlay();
    const mount = await mounted();
    mount.options.onReport?.({ position: 1224, duration: 1440 });

    const report = await waitFor(() => {
      const sent = calls.filter((call) => call.url.includes('/progress'));
      expect(sent).toHaveLength(1);
      return sent[0] as { url: string; init: RequestInit };
    });
    expect(report.url).toBe(`${window.location.origin}/api/v1/episodes/19/progress`);
    expect(report.init.method).toBe('POST');
    expect((report.init.headers as Record<string, string>)['x-player-token']).toBe('sekret');
    expect(JSON.parse(String(report.init.body))).toEqual({
      positionSeconds: 1224,
      durationSeconds: 1440,
    });
  });

  it('A5: a below-floor report is not sent; the first one past the floor is', async () => {
    const writes: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/health')) return Promise.resolve(jsonResponse({ ok: true }));
      if (url === '/api/v1/series/2') return Promise.resolve(jsonResponse(series()));
      if (url === '/api/v1/episodes/20/playback') return Promise.resolve(jsonResponse(playback()));
      if (url.includes('/progress')) {
        writes.push(url);
        return Promise.resolve({ ok: true, status: 204 } as unknown as Response);
      }
      return Promise.reject(new Error(`unexpected request: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPlay();
    const mount = await mounted();

    // A three-second peek asks for a report; the host must not turn it into a progress write.
    mount.options.onReport?.({ position: 5, duration: 1440 });
    await Promise.resolve();
    expect(writes).toHaveLength(0);

    mount.options.onReport?.({ position: 11, duration: 1440 });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toBe(`${window.location.origin}/api/v1/episodes/19/progress`);
  });

  it('sends nothing when the episode or the token is missing', async () => {
    const fetchMock = vi.fn((_input?: RequestInfo | URL) =>
      Promise.resolve({ ok: true } as unknown as Response),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderPlay(playState({ episodeId: null }));
    const mount = await mounted();
    mount.options.onReport?.({ position: 10, duration: 100 });

    // The reachability probe is the only request this route may make here; a progress write is not.
    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/progress')),
    ).toHaveLength(0);
    // And the pure writer agrees, without a token there is nobody to authenticate.
    expect(
      await reportProgress({ episodeId: null, token: 'sekret' }, { position: 1, duration: 2 }),
    ).toBe(false);
    expect(await reportProgress({ episodeId: 5, token: '' }, { position: 1, duration: 2 })).toBe(
      false,
    );
  });
});

/* ========================================================================== */
/* T40 §2 — o modo TV pede TV, e a pill de próximo episódio existe             */
/* ========================================================================== */

describe('/play — TV mode and the next episode (T40 §2)', () => {
  it('asks the library for TV mode and for the next episode pill', async () => {
    renderPlay();
    const mount = await mounted();

    expect(mount.options.tv).toBe(true);
    expect(typeof mount.options.onNext).toBe('function');
  });

  it('does not ask for a pill the series cannot back: no next episode, no onNext', async () => {
    stubApi({ series: series([episode(6, 19)]) });
    renderPlay();
    const mount = await mounted();

    expect(mount.options.tv).toBe(true);
    // Without `onNext` the library paints no pill at all — a dead control is worse than none.
    expect(mount.options.onNext).toBeUndefined();
  });

  it('opens the next episode of the series when the pill is pressed', async () => {
    renderPlay();
    const first = await mounted();
    first.options.onNext?.();

    // The same route, a new answer: the player is remounted on the next episode.
    await waitFor(() => expect(playerMounts).toHaveLength(2));
    const second = lastPlayerMount() as PlayerMountRecord;
    expect(second).not.toBe(first);
    expect(second.options.target).toEqual({ kind: 'torrent', hash: NEXT_HASH, index: 0 });
    expect(second.options.tv).toBe(true);
    // T46 §7: the next episode's bar also leads with season + episode, then the series.
    expect(second.options.title).toEqual({ episode: 'T4 · EP07', series: 'Tokyo Revengers' });
    // The episode it reports is the new one, on the same series.
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        calls.push(String(input));
        return Promise.resolve({ ok: true, status: 204 } as unknown as Response);
      }),
    );
    second.options.onReport?.({ position: 30, duration: 1440 });
    await waitFor(() =>
      expect(calls.some((url) => url.includes('/api/v1/episodes/20/progress'))).toBe(true),
    );
  });

  it('paints no fullscreen and no close button in the library’s own TV markup', async () => {
    // The real artifact, not the recorder: the ids are what a viewer without a remote cannot press.
    const { mount } = await import('@ravileal/liveplay-player');
    const host = document.createElement('div');
    document.body.append(host);
    const offline = ((): Promise<Response> =>
      Promise.reject(new Error('offline'))) as unknown as typeof fetch;
    // jsdom has no media stack; the markup is what this test is about.
    const media = window.HTMLMediaElement.prototype;
    const load = vi.spyOn(media, 'load').mockImplementation(() => undefined);
    const play = vi.spyOn(media, 'play').mockImplementation(() => Promise.resolve());
    const pause = vi.spyOn(media, 'pause').mockImplementation(() => undefined);

    const handle = mount(host, {
      baseUrl: 'http://127.0.0.1:8498',
      token: 'sekret',
      target: { kind: 'torrent', hash: HASH, index: 0 },
      autoplay: true,
      tv: true,
      onNext: () => undefined,
      onClose: () => undefined,
      fetch: offline,
    });

    expect(host.querySelector('#player')?.classList.contains('is-tv')).toBe(true);
    expect(host.querySelector('#pl-full')).toBeNull();
    expect(host.querySelector('#player-close')).toBeNull();
    // The pill is the one control the remote *does* reach.
    expect(host.querySelector('#seek-next-episode')).not.toBeNull();
    handle.destroy();
    host.remove();
    load.mockRestore();
    play.mockRestore();
    pause.mockRestore();
  });
});

/* ========================================================================== */
/* A remoção é do modo TV: o player de desktop mantém o (x) da biblioteca     */
/* ========================================================================== */

describe('the desktop player', () => {
  /**
   * `#player-close` is the library's desktop chrome (`withClose` in its markup, which `tv: true`
   * turns off). Removing the TV route's Sair must not touch it: the desktop mounts the same
   * library without `tv`, and the close button is how a mouse user leaves.
   */
  it('keeps the library’s close button when TV mode is not requested', async () => {
    const { mount } = await import('@ravileal/liveplay-player');
    const host = document.createElement('div');
    document.body.append(host);
    const offline = ((): Promise<Response> =>
      Promise.reject(new Error('offline'))) as unknown as typeof fetch;
    const media = window.HTMLMediaElement.prototype;
    const load = vi.spyOn(media, 'load').mockImplementation(() => undefined);
    const play = vi.spyOn(media, 'play').mockImplementation(() => Promise.resolve());
    const pause = vi.spyOn(media, 'pause').mockImplementation(() => undefined);

    const handle = mount(host, {
      baseUrl: 'http://127.0.0.1:8498',
      token: 'sekret',
      target: { kind: 'torrent', hash: HASH, index: 0 },
      autoplay: true,
      onClose: () => undefined,
      fetch: offline,
    });

    expect(host.querySelector('#player')?.classList.contains('is-tv')).toBe(false);
    expect(host.querySelector('#player-close')).not.toBeNull();
    handle.destroy();
    host.remove();
    load.mockRestore();
    play.mockRestore();
    pause.mockRestore();
  });
});

/* ========================================================================== */
/* Regressão: o player que não carrega não pode virar spinner eterno          */
/* ========================================================================== */

describe('/play — a player the route cannot load', () => {
  /**
   * Measured on the live TV: the answer carried `http://player.localhost`, which resolves to the
   * TV's own loopback, so the library mounted and `readyState` stayed `0` with nothing on screen
   * saying why. The route must ask the origin itself and paint a sentence with a way out.
   */
  it('paints the sentence, not an endless spinner, when the player origin is unreachable', async () => {
    stubApi({ playerReachable: false });

    renderPlay();

    expect(await screen.findByText(PLAYER_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
    // Nothing was mounted: a library retrying a dead socket is not a state the viewer can leave.
    expect(lastPlayerMount()).toBeNull();
  });

  it('fails the same way for an episode still downloading (mode live)', async () => {
    stubApi({ playerReachable: false });

    renderPlay(playState({ playback: playback({ mode: 'live', file_index: 0 }) }));

    expect(await screen.findByText(PLAYER_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(lastPlayerMount()).toBeNull();
  });

  it('mounts after a retry, once the player answers', async () => {
    stubApi({ playerReachable: false });
    renderPlay();
    await screen.findByText(PLAYER_UNREACHABLE_MESSAGE);

    // The stack is back (or the viewer fixed the address): the same route must recover.
    stubApi();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));

    expect((await mounted()).options.baseUrl).toBe('http://player.local:8498');
  });
});

/* ========================================================================== */
/* Spec 03, item 6 — the mount's own error branches and a next with no playback */
/* ========================================================================== */

describe('/play — a next episode that cannot be played', () => {
  it('offers no pill and opens nothing when the next episode has no playback', async () => {
    // `stubApi({next:null})` is the answer `/playback` gives for an episode with no file or stream.
    stubApi({ next: null });

    // ANTES: the "no playback" fetch stub is armed, the recorder is empty, no route rendered.
    expect(vi.isMockFunction(fetch)).toBe(true);
    expect(playerMounts).toHaveLength(0);
    expect(lastPlayerMount()).toBeNull();
    renderPlay();
    const mount = await mounted();

    // DURANTE: the current episode mounts in TV mode, but the plan has no next action.
    expect(mount.options.tv).toBe(true);
    expect(mount.options.onNext).toBeUndefined();
    expect(playerMounts).toHaveLength(1);
    expect(screen.queryByTestId('series-route')).toBeNull();
    expect(
      screen.queryByText('Nenhum episódio para tocar. Abra o player pela página da série.'),
    ).toBeNull();

    // DEPOIS: the one mount stayed up — no navigation to a dead player happened.
    expect(playerMounts).toHaveLength(1);
    expect(lastPlayerMount()?.destroyed).toBe(false);
    expect(screen.queryByTestId('series-route')).toBeNull();
  });

  it('paints the mount exception as a sentence instead of crashing the route', async () => {
    // ANTES: the throw fixture exists verbatim, the recorder is clean, no player was mounted.
    const boom = new Error('target sem hash nem ref');
    expect(boom.message).toBe('target sem hash nem ref');
    vi.mocked(mountPlayer).mockClear();
    expect(playerMounts).toHaveLength(0);
    expect(lastPlayerMount()).toBeNull();
    vi.mocked(mountPlayer).mockImplementationOnce(() => {
      throw boom;
    });

    // DURANTE: the mount was attempted, the throw was caught and the notice got the sentence.
    renderPlay();
    expect(await screen.findByText('Não foi possível abrir o player deste episódio.')).toBeTruthy();
    expect(vi.mocked(mountPlayer)).toHaveBeenCalledTimes(1);
    expect(lastPlayerMount()).toBeNull();

    // DEPOIS: no handle was kept, no player was painted, and the way out is still on screen.
    expect(playerMounts).toHaveLength(0);
    expect(document.querySelector('[data-tv-play-host] video')).toBeNull();
    expect(screen.getByRole('button', { name: 'Voltar para a série' })).toBeTruthy();
  });
});

describe('useTvPlayMount — a target the route cannot mount', () => {
  it('names the missing file and leaves the host empty', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const handleRef: { current: PlayerHandle | null } = { current: null };
    const onError = vi.fn();
    vi.mocked(mountPlayer).mockClear();

    // ANTES: the host is empty, no error was written and no mount was attempted.
    expect(host.childElementCount).toBe(0);
    expect(onError).not.toHaveBeenCalled();
    expect(mountPlayer).not.toHaveBeenCalled();

    // DURANTE: the gates are open by hand; the mount's own rule refuses the targetless state.
    const view = renderHook(() =>
      useTvPlayMount({
        state: playState({
          playback: playback({ hash: null, file_index: null, hls_url: null, playerUrl: '' }),
        }),
        hostRef: { current: host },
        handleRef,
        ready: true,
        loadPhase: 'ready',
        next: null,
        onNext: vi.fn(),
        onClose: vi.fn(),
        onReport: vi.fn(),
        onError,
      }),
    );
    expect(onError).toHaveBeenCalledWith('O player não informou o arquivo deste episódio.');
    expect(mountPlayer).not.toHaveBeenCalled();
    expect(host.childElementCount).toBe(0);

    // DEPOIS: one sentence, no handle and no route-level alert leaked from the bare hook.
    expect(onError).toHaveBeenCalledTimes(1);
    expect(handleRef.current).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    view.unmount();
    host.remove();
  });
});

/**
 * Defeitos 1 e 2 (run anime-tracker-ui-v8): o slider é **limpo** e o preenchimento é o azul do
 * AniDeck.
 *
 * A folha do player é lida como escrita (jsdom não resolve `var()`), e o que ela prova é o contrato
 * da fonte. O v6 pintava a banda da marca (`--tv-brand-from` + glow rosa/âmbar) no trilho e nas
 * pílulas para dar alcance ao anel; o operador mandou remover esse contorno colorido — o anel que
 * sobra é neutro. O preenchimento (trilho tocado, pílula de ação, volume e menu de legendas) é o
 * `--accent` da biblioteca, e o host o resolve para o azul novo do tema, não para o teal.
 *
 * A cor que o navegador realmente pinta é medida no Chromium, em `tests/tv-nav/v8-player.spec.ts`;
 * aqui fica só o que o jsdom consegue afirmar da folha.
 */
const PLAY_CSS = ['src/tv/tvPlay.css', 'apps/web/src/tv/tvPlay.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

const THEME_CSS = ['src/theme.css', 'apps/web/src/theme.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

/**
 * The sheet's declarations, comments stripped: the prose explains the v6 band by name, and what the
 * contract forbids is the *paint*, not the sentence that records why it is gone.
 */
const playCss = (): string =>
  PLAY_CSS === undefined ? '' : readFileSync(PLAY_CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const themeCss = (): string => (THEME_CSS === undefined ? '' : readFileSync(THEME_CSS, 'utf8'));

/** The rule a selector belongs to, selector lists included: `${selector}` up to the matching `}`. */
const playRule = (selector: string): string => {
  const source = playCss();
  const start = source.indexOf(selector);
  if (start < 0) return '';
  const open = source.indexOf('{', start);
  if (open < 0) return '';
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

/** Every colour a CSS value paints, as channels: `rgb(255 255 255 / 45%)` → `[255, 255, 255]`. */
const paintedColors = (value: string): Array<[number, number, number]> => {
  const found: Array<[number, number, number]> = [];
  for (const match of value.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/gi)) {
    found.push([Number(match[1]), Number(match[2]), Number(match[3])]);
  }
  return found;
};

/** The colours that read as a hue: a ring made of these is the band the operator rejected. */
const chromatic = (value: string): Array<[number, number, number]> =>
  paintedColors(value).filter(([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) > 8);

describe('/play — slider limpo e fill azul (run anime-tracker-ui-v8, defeitos 1 e 2)', () => {
  it('a folha não pinta mais a banda/shadow colorido da marca em estado nenhum', () => {
    const source = playCss();
    expect(source).not.toBe('');
    expect(source).not.toMatch(/--tv-brand-from|--tv-brand-to|--tv-brand-grad/);
    expect(source).not.toMatch(/rgb\(\s*255\s+77\s+141|rgb\(\s*255\s+154\s+61/);
  });

  it('o trilho focado pinta anel neutro, sem cor, e o foco continua legível', () => {
    for (const selector of [
      '.tv-play-host #pl-seek:focus .pl-seek-track',
      '.tv-play-host #pl-seek:focus-visible .pl-seek-track',
    ]) {
      const rule = playRule(selector);
      expect(rule, selector).not.toBe('');
      expect(rule, selector).not.toMatch(/var\(--tv-brand/);
      expect(rule, selector).not.toMatch(/gradient/);
      expect(chromatic(rule), selector).toEqual([]);
      // The ring is the one affordance the TV keeps: a neutral band, not a deletion.
      expect(rule, selector).toMatch(/box-shadow:\s*0 0 0 \d+px/);
    }
  });

  it('as pílulas focadas pintam anel neutro, sem cor', () => {
    for (const selector of [
      '.tv-play-host .pl-pill:focus',
      '.tv-play-host .pl-pill:focus-visible',
    ]) {
      const rule = playRule(selector);
      expect(rule, selector).not.toBe('');
      expect(rule, selector).not.toMatch(/var\(--tv-brand/);
      expect(chromatic(rule), selector).toEqual([]);
      expect(rule, selector).toMatch(/box-shadow:\s*0 0 0 \d+px/);
    }
  });

  it('o host resolve o accent da lib para o azul AniDeck, e o tema declara o token', () => {
    expect(playRule('.tv-play-host')).toMatch(/--accent:\s*var\(--tv-brand-blue\)/);
    expect(themeCss()).toMatch(/--tv-brand-blue:\s*#4ea1ff\s*;/i);
  });
});

/* ========================================================================== */
/* Spec 84 — botão de fullscreen do host em todos os layouts                  */
/* ========================================================================== */

describe('/play — host fullscreen button (spec 84)', () => {
  const define = (target: object, key: string, value: unknown): void => {
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
  };
  const protoRecord = HTMLElement.prototype as unknown as Record<string, unknown>;

  it('entra e sai do fullscreen no container .tv-play, alternando o rótulo', async () => {
    const requestedOn: unknown[] = [];
    const request = vi.fn(function (this: HTMLElement) {
      requestedOn.push(this);
      define(document, 'fullscreenElement', this);
      document.dispatchEvent(new Event('fullscreenchange'));
      return Promise.resolve();
    });
    const exit = vi.fn(() => {
      define(document, 'fullscreenElement', null);
      document.dispatchEvent(new Event('fullscreenchange'));
      return Promise.resolve();
    });
    define(HTMLElement.prototype, 'requestFullscreen', request);
    define(document, 'exitFullscreen', exit);
    define(document, 'fullscreenElement', null);

    renderPlay();
    const mount = await mounted();
    expect(mount.options.tv).toBe(true);

    // ANTES: botão presente com o rótulo de entrar, nenhum Saír e o player montado.
    const enter = screen.getByRole('button', { name: 'Tela cheia' });
    expect(enter.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(document.querySelector('#player-close')).toBeNull();

    // DURANTE: o clique pede fullscreen no container .tv-play e o rótulo vira sair.
    fireEvent.click(enter);
    expect(await screen.findByRole('button', { name: 'Sair da tela cheia' })).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    expect(requestedOn).toEqual([document.querySelector('.tv-play')]);
    expect(exit).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Tela cheia' })).toBeNull();

    // DEPOIS: o segundo clique chama exitFullscreen e o rótulo volta a entrar.
    fireEvent.click(screen.getByRole('button', { name: 'Sair da tela cheia' }));
    expect(await screen.findByRole('button', { name: 'Tela cheia' })).toBeTruthy();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();
  });

  it('protege contra clique duplo enquanto o pedido de fullscreen está pendente', async () => {
    const pending: { resolve: (() => void) | null } = { resolve: null };
    const request = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          pending.resolve = resolve;
        }),
    );
    const exit = vi.fn(() => Promise.resolve());
    define(HTMLElement.prototype, 'requestFullscreen', request);
    define(document, 'exitFullscreen', exit);
    define(document, 'fullscreenElement', null);

    renderPlay();
    await mounted();
    const enter = screen.getByRole('button', { name: 'Tela cheia' });

    // ANTES: sem chamadas.
    expect(request).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();

    // DURANTE: dois cliques seguidos ainda contam como um só pedido, e não como saída.
    fireEvent.click(enter);
    fireEvent.click(enter);
    expect(request).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Tela cheia' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();

    // DEPOIS: o evento de mudança sincroniza o rótulo e o botão volta a aceitar clique.
    define(document, 'fullscreenElement', document.querySelector('.tv-play'));
    pending.resolve?.();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Sair da tela cheia' })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sair da tela cheia' }));
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('sincroniza o rótulo quando o fullscreen muda por fora (Esc do sistema)', async () => {
    define(
      HTMLElement.prototype,
      'requestFullscreen',
      vi.fn(() => Promise.resolve()),
    );
    define(
      document,
      'exitFullscreen',
      vi.fn(() => Promise.resolve()),
    );
    define(document, 'fullscreenElement', null);

    renderPlay();
    await mounted();

    // ANTES: fora do fullscreen, o botão oferece entrar.
    expect(screen.getByRole('button', { name: 'Tela cheia' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();

    // DURANTE: o browser entra em fullscreen sem passar pelo clique do botão.
    define(document, 'fullscreenElement', document.querySelector('.tv-play'));
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(await screen.findByRole('button', { name: 'Sair da tela cheia' })).toBeTruthy();

    // DEPOIS: Esc/F11 do sistema sai e o evento devolve o rótulo de entrar.
    define(document, 'fullscreenElement', null);
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(await screen.findByRole('button', { name: 'Tela cheia' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();
  });

  it('usa os fallbacks webkitRequestFullscreen/webkitExitFullscreen e webkitfullscreenchange', async () => {
    const webkitRequest = vi.fn(function (this: HTMLElement) {
      define(document, 'webkitFullscreenElement', this);
      document.dispatchEvent(new Event('webkitfullscreenchange'));
      return Promise.resolve();
    });
    const webkitExit = vi.fn(() => {
      define(document, 'webkitFullscreenElement', null);
      document.dispatchEvent(new Event('webkitfullscreenchange'));
      return Promise.resolve();
    });
    delete protoRecord.requestFullscreen;
    define(HTMLElement.prototype, 'webkitRequestFullscreen', webkitRequest);
    define(document, 'webkitExitFullscreen', webkitExit);
    define(document, 'webkitFullscreenElement', null);

    renderPlay();
    await mounted();

    fireEvent.click(screen.getByRole('button', { name: 'Tela cheia' }));
    expect(await screen.findByRole('button', { name: 'Sair da tela cheia' })).toBeTruthy();
    expect(webkitRequest).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Sair da tela cheia' }));
    expect(await screen.findByRole('button', { name: 'Tela cheia' })).toBeTruthy();
    expect(webkitExit).toHaveBeenCalledTimes(1);
  });

  it('não aparece na tela de aviso: sem estado para montar ou player inalcançável', async () => {
    renderPlay(null);
    expect(await screen.findByRole('alert')).toBeTruthy();
    // AVISO 1: estado vazio pinta o aviso e nenhum botão de fullscreen.
    expect(screen.queryByRole('button', { name: 'Tela cheia' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();
    cleanup();

    stubApi({ playerReachable: false });
    renderPlay();
    await screen.findByText(PLAYER_UNREACHABLE_MESSAGE);
    // AVISO 2: player inalcançável também não oferece fullscreen.
    expect(screen.queryByRole('button', { name: 'Tela cheia' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();
  });

  it('acompanha o OSD: some com `.pl-stage.is-idle` e volta quando a atividade remove a classe', async () => {
    renderPlay();
    const mount = await mounted();
    const stage = document.createElement('div');
    stage.className = 'pl-stage';
    mount.container.appendChild(stage);
    const button = screen.getByRole('button', { name: 'Tela cheia' });

    // ANTES: OSD ativo, botão presente, visível e fora do estado idle.
    await waitFor(() => expect(button.getAttribute('data-idle')).toBe('false'));
    expect(button.getAttribute('aria-label')).toBe('Tela cheia');
    expect(screen.queryByRole('button', { name: 'Sair da tela cheia' })).toBeNull();

    // DURANTE: a biblioteca marca inatividade no stage depois do timeout; o botão some.
    stage.classList.add('is-idle');
    await waitFor(() => expect(button.getAttribute('data-idle')).toBe('true'));
    expect(button.getAttribute('aria-label')).toBe('Tela cheia');
    expect(button.getAttribute('aria-hidden')).toBe('true');
    expect(button.tabIndex).toBe(-1);

    // DEPOIS: atividade (classe removida pelo player) traz o botão de volta.
    stage.classList.remove('is-idle');
    await waitFor(() => expect(button.getAttribute('data-idle')).toBe('false'));
    expect(button.getAttribute('aria-hidden')).toBeNull();
    expect(button.tabIndex).toBe(0);
  });

  it('o CSS esconde o botão no idle com a transição do OSD', () => {
    const base = playRule('.tv-play-fullscreen');
    expect(base).toMatch(/transition:[^;]*opacity/);
    const idle = playRule(".tv-play-fullscreen[data-idle='true']");
    expect(idle).not.toBe('');
    expect(idle).toMatch(/opacity:\s*0/);
    expect(idle).toMatch(/transform:\s*translateY\(-8px\)/);
    expect(idle).toMatch(/pointer-events:\s*none/);
    expect(idle).toMatch(/visibility:\s*hidden/);
  });

  it('o CSS do botão garante alvo >= 44px, foco visível, safe-area e tokens do tema', () => {
    const base = playRule('.tv-play-fullscreen');
    expect(base).not.toBe('');
    expect(base).toMatch(/position:\s*absolute/);
    expect(base).toMatch(/top:\s*calc\(env\(safe-area-inset-top/);
    const right = playCss();
    expect(right).toMatch(
      /\.tv-play-fullscreen\s*\{[^}]*right:\s*calc\(env\(safe-area-inset-right/,
    );
    expect(base).toMatch(/min-width:\s*44px|width:\s*44px/);
    expect(base).toMatch(/min-height:\s*44px|height:\s*44px/);
    expect(base).toMatch(/touch-action:\s*manipulation/);
    expect(base).toMatch(/var\(--tv-/);
    expect(base).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    const focus = playCss();
    expect(focus).toMatch(/\.tv-play-fullscreen:focus-visible[^{]*\{[^}]*outline:\s*\d+px solid/);
    expect(focus).toMatch(/\.tv-play-fullscreen:focus-visible[^{]*\{[^}]*var\(--tv-/);
    const hover = playCss();
    expect(hover).toMatch(/\.tv-play-fullscreen:hover[^{]*\{[^}]*var\(--tv-/);
  });
});
