import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackDTO } from '../../api/types';
import { PLAYER_UNREACHABLE_MESSAGE } from '../../player/playerLoad';
import { PlayerModal } from './PlayerModal';

/**
 * T38 acceptance for the desktop player: the modal mounts the **library**, not an iframe.
 *
 * What the modal owes the library is the mount (`baseUrl` + `token` + the target the answer names),
 * and what it owes the viewer is the two ways out it always had — the footer button and Esc — plus
 * the sentence every failure becomes. The library is replaced by the recorder in
 * `src/test/fakePlayer.ts`.
 */
vi.mock('../../player/playerMount', () => import('../../test/fakePlayer'));

import { lastPlayerMount, resetPlayerMounts } from '../../test/fakePlayer';
import type { PlayerMountRecord } from '../../test/fakePlayer';

const HASH = 'abcd1234abcd1234abcd1234abcd1234abcd1234';
const EPISODE_ID = 41;

const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'live',
  hash: HASH,
  file_index: 2,
  title: 'Yagate Kimi ni Naru - 04',
  hls_url: null,
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'https://player.lan/play?token=tok',
  playerBaseUrl: 'https://player.lan/play',
  playerToken: 'tok',
  ...overrides,
});

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown as Response;

const stubPlayback = (
  answer: Response | Promise<Response>,
  options: { reachable?: boolean } = {},
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/playback')) return Promise.resolve(answer);
    // The route's reachability probe (`playerLoad.ts`): the real player answers its health route.
    if (url.endsWith('/api/health')) {
      return options.reachable === false
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(jsonResponse({ ok: true }));
    }
    return Promise.reject(new Error(`unexpected request: ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const mounted = async (): Promise<PlayerMountRecord> => {
  await waitFor(() => expect(lastPlayerMount()).not.toBeNull());
  const call = lastPlayerMount();
  if (call === null) throw new Error('the player was never mounted');
  return call;
};

const opened = (onClose = vi.fn()): { onClose: ReturnType<typeof vi.fn> } => {
  render(
    <PlayerModal
      target={{ kind: 'episode', id: EPISODE_ID, title: 'Episódio 4' }}
      onClose={onClose}
    />,
  );
  return { onClose };
};

beforeEach(() => {
  resetPlayerMounts();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('PlayerModal — the library in the modal', () => {
  it('mounts the player on the answer, with base and token apart and no iframe', async () => {
    stubPlayback(jsonResponse(playback()));

    opened();

    const mount = await mounted();
    expect(mount.options.baseUrl).toBe('https://player.lan/play');
    expect(mount.options.token).toBe('tok');
    expect(mount.options.target).toEqual({ kind: 'torrent', hash: HASH, index: 2 });
    expect(mount.options.autoplay).toBe(true);
    expect(document.querySelector('iframe')).toBeNull();
    // The 16:9 surface the player paints into is the one the modal always had.
    expect(document.querySelector('[data-player-surface]')).toBeTruthy();
    expect(mount.container.closest('[data-player-surface]')).toBeTruthy();
    expect(screen.getByText('PT-BR')).toBeTruthy();
    expect(screen.getByText('assistindo enquanto baixa')).toBeTruthy();
  });

  it('never passes a translate option: the library derives the track from the file', async () => {
    stubPlayback(
      jsonResponse(
        playback({ subtitle: { state: 'live', source: 'none', translated: false, track: null } }),
      ),
    );

    opened();

    const mount = await mounted();
    // 0.3.12 has no subtitle option: a file without a PT-BR track gets the automatic rendition
    // from the library itself while it downloads, and a file that carries one is played as it
    // came. The host only shows the verdict it already has.
    expect('translate' in mount.options).toBe(false);
    expect(screen.getByText('tradução ao vivo')).toBeTruthy();
  });

  it('mounts a library file as a local target, never as a torrent', async () => {
    const ref = Buffer.from('/animes/Yagate/S01E04.mkv', 'utf8').toString('base64url');
    stubPlayback(
      jsonResponse(
        playback({
          hash: null,
          file_index: null,
          hls_url: `https://player.lan/hls/local/${ref}/master.m3u8`,
          playerUrl: `https://player.lan/play?token=tok&local=${ref}&autoplay=1`,
        }),
      ),
    );

    opened();

    expect((await mounted()).options.target).toEqual({ kind: 'local', ref });
  });

  it('destroys the player when the modal closes', async () => {
    stubPlayback(jsonResponse(playback()));
    const onClose = vi.fn();
    const target = { kind: 'episode' as const, id: EPISODE_ID, title: 'Episódio 4' };
    const view = render(<PlayerModal target={target} onClose={onClose} />);
    await mounted();

    // The parent owns `target`: it closes by setting it to `null`, which unmounts the surface.
    view.rerender(<PlayerModal target={null} onClose={onClose} />);

    await waitFor(() => expect(lastPlayerMount()?.destroyed).toBe(true));
  });
});

describe('PlayerModal — the way out', () => {
  it('closes on Esc through the player, which owns the key while it is up', async () => {
    stubPlayback(jsonResponse(playback()));
    const { onClose } = opened();
    const mount = await mounted();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(mount.keys).toEqual(['Escape']);
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on the footer button, with or without a player mounted', async () => {
    stubPlayback(jsonResponse(playback({ mode: 'none', hash: null, file_index: null })));
    const { onClose } = opened();

    await screen.findByText('Nada para reproduzir');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));

    expect(onClose).toHaveBeenCalled();
  });
});

describe('PlayerModal — the answers that are not a player', () => {
  it('says the player is not configured on this stack', async () => {
    stubPlayback(jsonResponse({ error: 'player_disabled' }, 503));

    opened();

    expect(await screen.findByText('player não configurado neste stack')).toBeTruthy();
    expect(lastPlayerMount()).toBeNull();
  });

  it('says there is nothing to reproduce instead of painting an empty box', async () => {
    stubPlayback(jsonResponse(playback({ mode: 'none', hash: null, file_index: null })));

    opened();

    expect(await screen.findByText('Nada para reproduzir')).toBeTruthy();
    expect(lastPlayerMount()).toBeNull();
  });

  /**
   * The desktop half of the TV's "player travado": the answer pointed at an origin the browser
   * cannot reach (`player.localhost` outside the stack's host). The modal used to mount the
   * library and leave the spinner there forever; the sentence and the retry are the fix.
   */
  it('says the player is unreachable and offers a retry, instead of an endless spinner', async () => {
    stubPlayback(jsonResponse(playback()), { reachable: false });

    opened();

    expect(await screen.findByText(PLAYER_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
    expect(lastPlayerMount()).toBeNull();
  });

  it('mounts after a retry, once the player answers', async () => {
    stubPlayback(jsonResponse(playback()), { reachable: false });
    opened();
    await screen.findByText(PLAYER_UNREACHABLE_MESSAGE);

    // The origin is back (or the viewer moved the stack): the same modal must recover.
    stubPlayback(jsonResponse(playback()));
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));

    expect((await mounted()).options.baseUrl).toBe('https://player.lan/play');
  });
});

describe('PlayerModal — progress', () => {
  it('reports to the episode progress route with the token it was answered with', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.includes('/playback')) return Promise.resolve(jsonResponse(playback()));
      if (url.endsWith('/api/health')) return Promise.resolve(jsonResponse({ ok: true }));
      calls.push({ url, init });
      return Promise.resolve(jsonResponse({}, 204));
    });
    vi.stubGlobal('fetch', fetchMock);

    opened();
    const mount = await mounted();
    mount.options.onReport?.({ position: 60, duration: 1440 });

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.url).toBe(`${window.location.origin}/api/v1/episodes/${EPISODE_ID}/progress`);
    expect((calls[0]?.init.headers as Record<string, string>)['x-player-token']).toBe('tok');
  });

  it('A5: does not write a below-floor report from the desktop host', async () => {
    const writes: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/playback')) return Promise.resolve(jsonResponse(playback()));
      if (url.endsWith('/api/health')) return Promise.resolve(jsonResponse({ ok: true }));
      writes.push(url);
      return Promise.resolve(jsonResponse({}, 204));
    });
    vi.stubGlobal('fetch', fetchMock);

    opened();
    const mount = await mounted();
    mount.options.onReport?.({ position: 4, duration: 1440 });
    await Promise.resolve();
    expect(writes.filter((url) => url.includes('/progress'))).toHaveLength(0);

    mount.options.onReport?.({ position: 12, duration: 1440 });
    await waitFor(() => expect(writes.filter((url) => url.includes('/progress'))).toHaveLength(1));
  });

  it('reports nothing for a queue row, which has no episode of its own', async () => {
    const fetchMock = stubPlayback(jsonResponse(playback()));
    render(
      <PlayerModal
        target={{ kind: 'queue', id: 'ffffffff-0000-0000-0000-000000000001', title: 'Fila' }}
        onClose={vi.fn()}
      />,
    );

    const mount = await mounted();
    mount.options.onReport?.({ position: 60, duration: 1440 });

    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/progress'))).toBe(false);
  });
});

/**
 * The half of "não aparece legenda nenhuma" the viewer read first.
 *
 * While the player was still reading the file's track list, the api answered
 * `subtitle:{state:"none"}` with the `subtitle_pending` note and the modal's badge said **sem
 * legenda**; a moment later the track appeared and the badge corrected itself. The badge may only
 * claim an absence the api confirmed, and the modal must be able to reach that confirmation on its
 * own instead of asking the viewer to close and reopen.
 */
describe('PlayerModal — the subtitle badge is not a guess', () => {
  const NO_TRACK = { state: 'none', source: 'none', translated: false, track: null } as const;

  it('says the subtitle is being looked up instead of claiming there is none', async () => {
    stubPlayback(jsonResponse(playback({ subtitle: NO_TRACK, reason: 'subtitle_pending' })));

    opened();

    expect(await screen.findByText('procurando legenda')).toBeTruthy();
    expect(screen.queryByText('sem legenda')).toBeNull();
  });

  it('asks again while the answer is provisional and wears the verdict it lands on', async () => {
    let reads = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/playback')) {
        reads += 1;
        return Promise.resolve(
          jsonResponse(
            reads === 1 ? playback({ subtitle: NO_TRACK, reason: 'subtitle_pending' }) : playback(),
          ),
        );
      }
      if (url.endsWith('/api/health')) return Promise.resolve(jsonResponse({ ok: true }));
      return Promise.reject(new Error(`unexpected request: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    opened();

    expect(await screen.findByText('procurando legenda')).toBeTruthy();
    // The re-read lands on the real verdict, with no close/reopen and no "sem legenda" in between.
    expect(await screen.findByText('PT-BR', undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText('sem legenda')).toBeNull();
    expect(reads).toBeGreaterThan(1);
  });

  it('says sem legenda when the absence is the final answer', async () => {
    stubPlayback(
      jsonResponse(playback({ mode: 'file', subtitle: NO_TRACK, reason: 'library_file' })),
    );

    opened();

    expect(await screen.findByText('sem legenda')).toBeTruthy();
  });

  it('wears no subtitle verdict at all when the read failed', async () => {
    stubPlayback(jsonResponse({ error: 'player_disabled' }, 503));

    opened();

    expect(await screen.findByText('player não configurado neste stack')).toBeTruthy();
    expect(screen.queryByText('sem legenda')).toBeNull();
    expect(screen.queryByText('procurando legenda')).toBeNull();
  });
});
