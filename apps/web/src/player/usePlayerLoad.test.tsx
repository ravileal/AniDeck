import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackMode } from '../api/types';
import { PLAYER_STUCK_MESSAGE, PLAYER_UNREACHABLE_MESSAGE } from './playerLoad';
import { usePlayerLoad } from './usePlayerLoad';

/**
 * The host's own load state (`usePlayerLoad.ts`), measured without a browser and without the
 * library: a host box, a `<video>` the library would have painted, and the two ways a player fails.
 *
 * This is the regression the TV reported: the route mounted the library on an origin that cannot
 * answer and had no state to leave, so the viewer sat on a spinner until the library's own 60×2 s
 * retry budget ran out. Both failures below used to be invisible to the host.
 */

/** A host box with the player's `<video>` inside it, as the library paints it. */
const hostWithVideo = (readyState = 0): HTMLDivElement => {
  const host = document.createElement('div');
  const video = document.createElement('video');
  Object.defineProperty(video, 'readyState', { value: readyState, configurable: true });
  Object.defineProperty(video, 'currentTime', { value: 0, configurable: true });
  host.append(video);
  return host;
};

const reachableFetch = (): typeof fetch =>
  vi.fn(() =>
    Promise.resolve({ type: 'opaque' } as unknown as Response),
  ) as unknown as typeof fetch;

const refusingFetch = (): typeof fetch =>
  vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;

const renderGuard = (
  host: HTMLDivElement,
  options: { baseUrl?: string | null; mode?: PlaybackMode; active?: boolean } = {},
): ReturnType<typeof renderHook<ReturnType<typeof usePlayerLoad>, unknown>> =>
  renderHook(() =>
    usePlayerLoad({
      hostRef: { current: host },
      baseUrl: options.baseUrl === undefined ? 'http://player.localhost' : options.baseUrl,
      mode: options.mode ?? 'file',
      active: options.active ?? true,
    }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('usePlayerLoad — the origin', () => {
  it('fails with a sentence when the player origin refuses the connection', async () => {
    vi.stubGlobal('fetch', refusingFetch());

    const { result } = renderGuard(hostWithVideo());

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.phase).toBe('failed');
    expect(result.current.message).toBe(PLAYER_UNREACHABLE_MESSAGE);
  });

  it('mounts (ready) once the origin answers', async () => {
    vi.stubGlobal('fetch', reachableFetch());

    const { result } = renderGuard(hostWithVideo(4));

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.phase).toBe('ready');
    expect(result.current.message).toBeNull();
  });

  it('probes again on retry, after the viewer asked', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ type: 'opaque' } as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderGuard(hostWithVideo(4));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.phase).toBe('failed');

    act(() => result.current.retry());
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe('ready');
  });

  it('stays idle while the screen has nothing to mount', async () => {
    const fetchMock = reachableFetch();
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderGuard(hostWithVideo(), { baseUrl: null, active: false });
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('probing');
  });
});

describe('usePlayerLoad — the video that never starts', () => {
  it('reports a file that sits at readyState 0 past its budget', async () => {
    vi.stubGlobal('fetch', reachableFetch());
    vi.useFakeTimers();
    const { result } = renderGuard(hostWithVideo(0), { mode: 'file' });

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.phase).toBe('ready');

    await act(async () => {
      vi.advanceTimersByTime(13_000);
    });

    expect(result.current.phase).toBe('failed');
    expect(result.current.message).toBe(PLAYER_STUCK_MESSAGE);
  });

  it('does not fail a video that is already playing', async () => {
    vi.stubGlobal('fetch', reachableFetch());
    vi.useFakeTimers();
    const { result } = renderGuard(hostWithVideo(4), { mode: 'file' });

    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(120_000);
    });

    expect(result.current.phase).toBe('ready');
  });

  it('gives the episode still downloading the longer budget', async () => {
    vi.stubGlobal('fetch', reachableFetch());
    vi.useFakeTimers();
    const { result } = renderGuard(hostWithVideo(0), { mode: 'live' });

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.phase).toBe('ready');

    // Waiting for the first bytes of a torrent is legitimate: the file budget is not the verdict.
    await act(async () => {
      vi.advanceTimersByTime(13_000);
    });
    expect(result.current.phase).toBe('ready');

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current.phase).toBe('failed');
    expect(result.current.message).toBe(PLAYER_STUCK_MESSAGE);
  });
});
