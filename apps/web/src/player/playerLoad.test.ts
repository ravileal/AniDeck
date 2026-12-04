import { describe, expect, it, vi } from 'vitest';
import {
  PLAYER_LIVE_READY_TIMEOUT_MS,
  PLAYER_READY_TIMEOUT_MS,
  PLAYER_STUCK_MESSAGE,
  PLAYER_UNREACHABLE_MESSAGE,
  playerHealthUrl,
  playerReachable,
  playerStalled,
  playbackStarted,
  readyBudgetMs,
} from './playerLoad';

/**
 * The two questions the host asks about a player it did not write (see `playerLoad.ts`).
 *
 * Both are about the failure the TV reported: `player.localhost` is a loopback alias in every
 * browser, so the player never answers, `readyState` stays `0`, and the library retries silently.
 * These tests pin the verdicts the screens depend on — reachable or not, started or not, and how
 * long an episode still downloading is allowed to wait.
 */

/** A fetch that answers like a browser that cannot resolve the host. */
const refusingFetch = (): typeof fetch =>
  vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;

describe('playerReachable — is the origin there at all', () => {
  it('asks the player health route of the base it was given', () => {
    expect(playerHealthUrl('http://player.localhost')).toBe('http://player.localhost/api/health');
    expect(playerHealthUrl('/player/')).toBe('/player/api/health');
  });

  it('answers false when the origin refuses the connection', async () => {
    expect(await playerReachable('http://player.localhost', { fetchImpl: refusingFetch() })).toBe(
      false,
    );
  });

  it('answers true on any answer, even an opaque cross-origin one', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve({ type: 'opaque', ok: false, status: 0 } as unknown as Response),
    ) as unknown as typeof fetch;

    expect(await playerReachable('http://player.localhost', { fetchImpl })).toBe(true);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    // The question is reachability, not the body: `no-cors` is what keeps a cross-origin player
    // from turning a 401 into "the origin is down".
    expect(init.mode).toBe('no-cors');
  });

  it('gives up on an origin that never answers', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }) as unknown as typeof fetch;

      const answer = playerReachable('http://player.localhost', { fetchImpl, timeoutMs: 50 });
      await vi.advanceTimersByTimeAsync(80);

      expect(await answer).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('playbackStarted / playerStalled — did the player leave readyState 0', () => {
  it('counts buffered data and a moving clock as started', () => {
    expect(playbackStarted(null)).toBe(false);
    expect(playbackStarted({ readyState: 0, currentTime: 0 })).toBe(false);
    expect(playbackStarted({ readyState: 1, currentTime: 0 })).toBe(true);
    expect(playbackStarted({ readyState: 0, currentTime: 2.5 })).toBe(true);
  });

  it('gives a file the short budget and a download the long one', () => {
    expect(readyBudgetMs('file')).toBe(PLAYER_READY_TIMEOUT_MS);
    expect(readyBudgetMs('live')).toBe(PLAYER_LIVE_READY_TIMEOUT_MS);
    expect(PLAYER_LIVE_READY_TIMEOUT_MS).toBeGreaterThan(PLAYER_READY_TIMEOUT_MS);

    expect(playerStalled(PLAYER_READY_TIMEOUT_MS - 1, 'file')).toBe(false);
    expect(playerStalled(PLAYER_READY_TIMEOUT_MS, 'file')).toBe(true);
    // A torrent still fetching its first bytes is not a broken player yet.
    expect(playerStalled(PLAYER_READY_TIMEOUT_MS, 'live')).toBe(false);
    expect(playerStalled(PLAYER_LIVE_READY_TIMEOUT_MS, 'live')).toBe(true);
  });

  it('names the two failures in the viewer language', () => {
    expect(PLAYER_UNREACHABLE_MESSAGE).toMatch(/conectar ao player/i);
    expect(PLAYER_STUCK_MESSAGE).toMatch(/não começou a reproduzir/i);
  });
});
