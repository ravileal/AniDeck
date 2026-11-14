import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { PlaybackDTO } from '../api/types';
import { reportProgress } from '../player/progressReport';
import { TvPlayPage } from './TvPlayPage';
import { tvPlayState } from './tvPlayState';
import type { TvPlayState } from './tvPlayState';

/**
 * T38 acceptance for `/tv/play`: the player mounted *inside* the app.
 *
 * Four things are the whole route, and each one is a bug if it goes the other way:
 *
 * 1. **it mounts the library** with the pair the api answered (`baseUrl`, `token` — kept apart) and
 *    the target derived from the playback, once, and destroys it on the way out;
 * 2. **keys are routed, not shared**: a press goes to `handleKey`, and only a consumed one is
 *    swallowed — a bubble listener registered by anyone else never sees it;
 * 3. **`onClose` is a route**: Esc/461 lands on `/tv/series/:id`, with the series id the answer
 *    carried, and never on a black screen;
 * 4. **`onReport` is the existing progress route**, POSTed from this origin with `X-Player-Token`.
 *
 * The library itself is the recorder in `src/test/fakePlayer.ts`; the real one needs `MediaSource`.
 */
vi.mock('../player/playerMount', () => import('../test/fakePlayer'));

import { lastPlayerMount, resetPlayerMounts } from '../test/fakePlayer';
import type { PlayerMountRecord } from '../test/fakePlayer';

const HASH = '0123456789abcdef0123456789abcdef01234567';

const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 1,
  title: 'Tokyo Revengers · E06',
  hls_url: null,
  subtitle: { state: 'live', source: 'none' },
  playerUrl: 'http://player.local:8498?token=sekret&hash=' + HASH,
  playerBaseUrl: 'http://player.local:8498',
  playerToken: 'sekret',
  ...overrides,
});

const playState = (overrides: Partial<TvPlayState> = {}): TvPlayState =>
  tvPlayState({
    playback: playback(),
    title: 'Tokyo Revengers · E06',
    seriesId: 2,
    episodeId: 19,
    translate: true,
    ...overrides,
  });

/** What the player route lands on when it closes. */
function SeriesProbe(): ReactElement {
  const location = useLocation();
  return <div data-testid="series-route">{location.pathname}</div>;
}

/** What `/tv` (the shelf) lands on, for the answer with no series. */
function ShelfProbe(): ReactElement {
  return <div data-testid="shelf-route">estante</div>;
}

const renderPlay = (state: unknown = playState()): void => {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/tv/play', state }]}>
      <Routes>
        <Route path="/tv/play" element={<TvPlayPage />} />
        <Route path="/tv/series/:id" element={<SeriesProbe />} />
        <Route path="/tv" element={<ShelfProbe />} />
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('/tv/play — mounting the library', () => {
  it('mounts once with the base, the token and the torrent target of the answer', async () => {
    renderPlay();

    const mount = await mounted();
    expect(mount.container.isConnected).toBe(true);
    expect(mount.options.baseUrl).toBe('http://player.local:8498');
    expect(mount.options.token).toBe('sekret');
    expect(mount.options.target).toEqual({ kind: 'torrent', hash: HASH, index: 1 });
    expect(mount.options.autoplay).toBe(true);
    expect(mount.options.translate).toBe(true);
    expect(mount.options.title).toBe('Tokyo Revengers · E06');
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
      <MemoryRouter initialEntries={[{ pathname: '/tv/play', state: playState() }]}>
        <Routes>
          <Route path="/tv/play" element={<TvPlayPage />} />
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
    expect(screen.getByRole('button', { name: 'Voltar para a série' })).toBeTruthy();
  });
});

describe('/tv/play — the remote', () => {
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

describe('/tv/play — the way out', () => {
  it('goes back to the series on Escape, as a route', async () => {
    renderPlay();
    const mount = await mounted();

    press('Escape');

    // The fake answers `Escape` the way the library documents: it calls `onClose`.
    expect(mount.keys).toEqual(['Escape']);
    const landed = await screen.findByTestId('series-route');
    expect(landed.textContent).toBe('/tv/series/2');
  });

  it('goes back to the series on the webOS back key too', async () => {
    renderPlay();
    await mounted();

    press('Unidentified', 461);

    expect((await screen.findByTestId('series-route')).textContent).toBe('/tv/series/2');
  });

  it('falls back to the shelf when the answer carries no series', async () => {
    renderPlay(playState({ seriesId: null }));
    await mounted();

    press('Escape');

    expect(await screen.findByTestId('shelf-route')).toBeTruthy();
  });
});

describe('/tv/play — progress', () => {
  it('writes the player report to the episode progress route, with the token', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), init });
      return Promise.resolve({ ok: true, status: 204 } as unknown as Response);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlay();
    const mount = await mounted();
    mount.options.onReport?.({ position: 1224, duration: 1440 });

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.url).toBe(`${window.location.origin}/api/v1/episodes/19/progress`);
    expect(calls[0]?.init.method).toBe('POST');
    expect((calls[0]?.init.headers as Record<string, string>)['x-player-token']).toBe('sekret');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      positionSeconds: 1224,
      durationSeconds: 1440,
    });
  });

  it('sends nothing when the episode or the token is missing', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true } as unknown as Response));
    vi.stubGlobal('fetch', fetchMock);

    renderPlay(playState({ episodeId: null }));
    const mount = await mounted();
    mount.options.onReport?.({ position: 10, duration: 100 });

    expect(fetchMock).not.toHaveBeenCalled();
    // And the pure writer agrees, without a token there is nobody to authenticate.
    expect(
      await reportProgress({ episodeId: null, token: 'sekret' }, { position: 1, duration: 2 }),
    ).toBe(false);
    expect(await reportProgress({ episodeId: 5, token: '' }, { position: 1, duration: 2 })).toBe(
      false,
    );
  });
});
