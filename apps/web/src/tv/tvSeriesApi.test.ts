import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchEpisode, WATCH_REQUEST_TIMEOUT_MS } from './tvSeriesApi';

/**
 * T71 — the TV's own submission client.
 *
 * The screen does not go through `../api/client` for this route: it needs the status, and it used
 * to hand the raw `AbortError` to the caller, which the card printed verbatim ("signal is aborted
 * without reason") over a download the api had in fact queued. A budget that expires is an answer
 * now — "still preparing" — and only a real refusal still throws.
 */

const hangUntilAborted = (): ReturnType<typeof vi.fn> => {
  const mock = vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('signal is aborted without reason', 'AbortError')),
        );
      }),
  );
  vi.stubGlobal('fetch', mock);
  return mock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('watchEpisode — an expired budget is "still preparing" (T71)', () => {
  it('answers a preparing phase instead of throwing the abort', async () => {
    hangUntilAborted();

    const answer = await watchEpisode(2, 4, 1, { timeoutMs: 5 });

    expect(answer).toEqual({
      status: 202,
      queueItemId: null,
      state: 'preparing',
      playback: null,
      timedOut: true,
    });
  });

  it('keeps the api answer, phase included, when the route answers in time', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ queueItemId: 'q-1', state: 'preparing', playback: null }), {
            status: 202,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );

    const answer = await watchEpisode(2, 4, 1);

    expect(answer).toMatchObject({ status: 202, queueItemId: 'q-1', state: 'preparing' });
    expect(answer.playback).toBeNull();
    expect(answer.timedOut).toBe(false);
  });

  it('still throws a refusal the api really sent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'no_release', message: 'nothing covers it' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );

    await expect(watchEpisode(2, 4, 1)).rejects.toMatchObject({
      status: 404,
      code: 'no_release',
    });
  });

  it('keeps a budget that is long enough for the route and short enough for a viewer', () => {
    // The route answers as soon as the queue row exists; this is a transport guard, not a wait.
    expect(WATCH_REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });
});
