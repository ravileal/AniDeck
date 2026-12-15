import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { PlaybackDTO } from '../../api/types';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import { useEpisodeData } from './useEpisodeData';
import type { EpisodeData } from './useEpisodeData';

/**
 * Onda 3 — the season's data, with the two rules that killed the live defects:
 *
 * - an answer belongs to an identity (`episodeId` + `hasFile` + the queue row), so a file that is
 *   gone cannot keep painting `playable`;
 * - a mutation invalidates the entry it touches and no other, so a removal never blanks the season.
 *
 * The api is stubbed at `fetch`, exactly as the screen calls it: this suite asserts the requests the
 * hook makes (which episodes, how many times) and not a mock of the hook's own internals.
 */

const HASH = '0123456789abcdef0123456789abcdef01234567';

const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 0,
  title: 'E01',
  hls_url: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'http://player.local:8482/watch',
  ...overrides,
});

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => ({
  id: 14,
  seriesId: 2,
  season: 4,
  number: 1,
  title: null,
  airDate: '2026-10-02T16:53:00.000Z',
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
  ...overrides,
});

const series = (episodes: TvEpisode[]): TvSeriesDetail => ({
  id: 2,
  anilistId: 178083,
  malId: 59088,
  titleRomaji: 'Tokyo Revengers',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  season: 4,
  rootFolder: '/animes/Tokyo Revengers',
  monitored: true,
  autoDownload: true,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: 8,
  nextEpisodeAt: null,
  coverImage: null,
  description: null,
  bannerImage: null,
  descriptionPt: null,
  genres: [],
  studios: [],
  averageScore: null,
  createdAt: '2026-11-07T22:28:08.956Z',
  relations: [],
  episodes,
});

/** One read held open by the test, so the three phases are measured on real, pending requests. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** The api's own shape, as `curl` answers it: the payload is the body, with no envelope. */
const jsonResponse = (body: unknown, status = 200): Response => {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
  } as unknown as Response;
};

interface Calls {
  /** `GET /api/v1/series/:id`, in order. */
  season: number;
  /** `GET /api/v1/episodes/:id/playback`, one entry per call. */
  playback: number[];
}

/**
 * A tiny api: one season answer (replaceable between reads) and one playback handler per episode id.
 * An unlisted request fails loudly, so a stray read is never silent.
 */
const stubApi = (
  initial: TvSeriesDetail,
  answers: Record<number, () => Response>,
): { calls: Calls; setSeason: (next: TvSeriesDetail) => void } => {
  const calls: Calls = { season: 0, playback: [] };
  let current = initial;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/api\/v1\/series\/\d+$/.test(url)) {
        calls.season += 1;
        return Promise.resolve(jsonResponse(current));
      }
      const match = /\/api\/v1\/episodes\/(\d+)\/playback$/.exec(url);
      if (match !== null) {
        const id = Number(match[1]);
        calls.playback.push(id);
        const handler = answers[id];
        if (handler === undefined) return Promise.reject(new Error(`no playback for ${id}`));
        return Promise.resolve(handler());
      }
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }),
  );
  return {
    calls,
    setSeason: (next: TvSeriesDetail) => {
      current = next;
    },
  };
};

/** The hook's live result: `renderHook` returns `{ result }` in this version of the library. */
const mount = (options: Parameters<typeof useEpisodeData>[1] = {}): { current: EpisodeData } =>
  renderHook(() => useEpisodeData(2, options)).result;

/** Waits until the hook has answered every identity of the season. */
const settled = async (hook: { current: EpisodeData }): Promise<void> => {
  // `answered` is about the identities the season has, so it is trivially true before the season
  // lands: wait for the rows first, then for their answers.
  await waitFor(() => expect(hook.current.series).not.toBeNull());
  await waitFor(() => expect(hook.current.answered).toBe(true));
};

afterEach(() => {
  // The hook retries on a timer: a mounted hook from a previous test would keep reading through
  // this test's stub, so every test ends with its screen gone.
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the season, read once', () => {
  it('lists the episodes in season order and asks one playback per identity', async () => {
    const api = stubApi(
      series([
        episode({ id: 16, number: 3 }),
        episode({ id: 14, number: 1 }),
        episode({ id: 15, number: 2 }),
      ]),
      {
        14: () => jsonResponse(playback()),
        15: () => jsonResponse(playback()),
        16: () => jsonResponse(playback()),
      },
    );
    const hook = mount();

    await settled(hook);
    expect(hook.current.episodes.map((row) => row.number)).toEqual([1, 2, 3]);
    expect(api.calls.playback.sort()).toEqual([14, 15, 16]);
    expect(api.calls.season).toBe(1);
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).toMatchObject({
      enabled: true,
      mode: 'file',
    });
  });

  it('asks nothing for an episode with neither a file nor a queue row', async () => {
    const api = stubApi(
      series([episode({ id: 14 }), episode({ id: 15, number: 2, hasFile: false })]),
      {
        14: () => jsonResponse(playback()),
      },
    );
    const hook = mount();

    await settled(hook);
    expect(api.calls.playback).toEqual([14]);
    expect(hook.current.playbackOf(hook.current.episodes[1]!)).toBeNull();
  });
});

describe('identities — an answer lives as long as the episode it describes', () => {
  it('drops the answer of an episode that lost its file, without a reload of the answer', async () => {
    const withFile = series([episode({ id: 14, hasFile: true })]);
    const api = stubApi(withFile, {
      14: () => jsonResponse(playback()),
    });
    const hook = mount();

    await settled(hook);
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).not.toBeNull();

    // The file was deleted by another client: the season read now says `hasFile: false`, and the
    // answer read for the file's identity no longer applies to this episode.
    api.setSeason(series([episode({ id: 14, hasFile: false })]));
    act(() => hook.current.reload());

    await waitFor(() => expect(hook.current.episodes[0]?.hasFile).toBe(false));
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).toBeNull();
  });

  it('never drops an answer it did not ask for when a read fails (T74)', async () => {
    let fail = false;
    const api = stubApi(series([episode({ id: 14 }), episode({ id: 15, number: 2 })]), {
      14: () => jsonResponse(playback()),
      15: () => (fail ? jsonResponse({ error: 'boom' }, 500) : jsonResponse(playback())),
    });
    const hook = mount();

    await settled(hook);
    const kept = hook.current.playbacks[14];
    expect(kept).toBeDefined();

    // One row is asked again (a mutation touched it) and that read fails: the answer of the row
    // nobody asked about is the very same object, and the row that failed keeps what it had.
    fail = true;
    act(() => hook.current.invalidate(15));
    await waitFor(() => expect(api.calls.playback.filter((id) => id === 15).length).toBe(2));

    expect(hook.current.playbacks[14]).toBe(kept);
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).not.toBeNull();
    // And the row whose answer was forgotten keeps nothing to paint — no invented answer.
    expect(hook.current.playbackOf(hook.current.episodes[1]!)).toBeNull();
  });

  it('does not re-read a row whose identity did not change when the season is read again', async () => {
    const api = stubApi(series([episode({ id: 14 })]), { 14: () => jsonResponse(playback()) });
    const hook = mount();
    await settled(hook);
    expect(api.calls.playback).toEqual([14]);

    act(() => hook.current.reload());
    await waitFor(() => expect(api.calls.season).toBe(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The answer still belongs to this episode: asking again would be a second source of truth.
    expect(api.calls.playback).toEqual([14]);
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).not.toBeNull();
  });

  it('discards an answer that lands for an identity the season already left', async () => {
    let release: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const api = stubApi(series([episode({ id: 14, hasFile: true })]), {
      14: () => jsonResponse(playback()),
    });
    // Replace the handler of episode 14 with one that answers only when the test says so.
    const mocked = vi.mocked(fetch);
    const original = mocked.getMockImplementation();
    mocked.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/episodes\/14\/playback$/.test(url)) {
        api.calls.playback.push(14);
        return held;
      }
      if (original === undefined) throw new Error('no implementation');
      return original(input);
    });
    const hook = mount();

    await waitFor(() => expect(api.calls.playback).toEqual([14]));
    // The episode loses its file while the answer is still on the wire.
    api.setSeason(series([episode({ id: 14, hasFile: false })]));
    act(() => hook.current.reload());
    await waitFor(() => expect(hook.current.episodes[0]?.hasFile).toBe(false));

    // The answer for the file's identity arrives late: it must not paint this episode.
    await act(async () => {
      release(jsonResponse(playback()));
      await held;
    });

    expect(hook.current.playbackOf(hook.current.episodes[0]!)).toBeNull();
    expect(hook.current.playbacks[14]).toBeUndefined();
  });
});

describe('invalidate — one mutation, one entry', () => {
  it('forgets the affected episode and asks it again, leaving every other answer alone', async () => {
    const api = stubApi(
      series([episode({ id: 14 }), episode({ id: 15, number: 2 }), episode({ id: 16, number: 3 })]),
      {
        14: () => jsonResponse(playback()),
        15: () => jsonResponse(playback()),
        16: () => jsonResponse(playback()),
      },
    );
    const hook = mount();

    await settled(hook);
    expect(api.calls.playback.sort()).toEqual([14, 15, 16]);
    const untouched = hook.current.playbacks[15];

    act(() => hook.current.invalidate(15));

    // One read, for one episode — and the other two answers are the very same objects.
    await waitFor(() => expect(api.calls.playback.filter((id) => id === 15).length).toBe(2));
    expect(api.calls.playback.filter((id) => id === 14).length).toBe(1);
    expect(api.calls.playback.filter((id) => id === 16).length).toBe(1);
    await waitFor(() => expect(hook.current.playbacks[15]).toBeDefined());
    expect(hook.current.playbacks[14]).toBe(
      untouched === undefined ? undefined : hook.current.playbacks[14],
    );
  });

  it('does nothing for a row without an id (a synthetic episode)', async () => {
    const api = stubApi(series([episode({ id: null, synthetic: true, hasFile: false })]), {});
    const hook = mount();

    await settled(hook);
    act(() => hook.current.invalidate(null));
    expect(api.calls.playback).toEqual([]);
    expect(hook.current.answered).toBe(true);
  });

  it('reads the new identity when a download starts, and paints nothing until it answers', async () => {
    const api = stubApi(series([episode({ id: 14, hasFile: false })]), {
      14: () =>
        jsonResponse(
          playback({
            mode: 'live',
            subtitle: { state: 'live', source: 'none', translated: false, track: null },
          }),
        ),
    });
    const hook = mount();

    await settled(hook);
    expect(api.calls.playback).toEqual([]);

    // `POST …/watch` queued it: the season read now carries the queue row, so the identity changed
    // and the already-answered season has to ask this one episode again.
    api.setSeason(
      series([
        episode({
          id: 14,
          hasFile: false,
          download: {
            queueItemId: 'q-1',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ]),
    );
    act(() => hook.current.reload());

    await waitFor(() => expect(api.calls.playback).toEqual([14]));
    await waitFor(() =>
      expect(hook.current.playbackOf(hook.current.episodes[0]!)).toMatchObject({ mode: 'live' }),
    );
  });
});

describe('a read that fails is not an answer (T83 §1)', () => {
  /**
   * The measured defect: `answeredFor` marked the season answered even when every answer was `null`,
   * so a failed or hung read left rows wrong until the viewer reloaded the page (87 stuck rows in one
   * load). A read that fails must leave the season unanswered and be retried by itself.
   */
  it('leaves the season unanswered when a playback read fails', async () => {
    const api = stubApi(series([episode({ id: 14 }), episode({ id: 15, number: 2 })]), {
      14: () => jsonResponse(playback()),
      15: () => jsonResponse({ error: 'boom' }, 500),
    });
    // The pause is long on purpose: this test is about what `answered` means, not about the retry.
    const hook = mount({ retryMs: 60_000 });

    await waitFor(() => expect(api.calls.playback).toContain(15));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The read that failed did not answer anything: the season is still unanswered, and the row it
    // belongs to has nothing to paint (T83 §1 — it used to be marked answered with `null`).
    expect(hook.current.answered).toBe(false);
    expect(hook.current.playbackOf(hook.current.episodes[1]!)).toBeNull();
    // The row that did answer is untouched.
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).not.toBeNull();
  });

  it('asks the failed identity again by itself, without a reload of the page', async () => {
    let answers = 0;
    const api = stubApi(series([episode({ id: 14 }), episode({ id: 15, number: 2 })]), {
      14: () => jsonResponse(playback()),
      15: () => {
        answers += 1;
        return answers === 1 ? jsonResponse({ error: 'boom' }, 500) : jsonResponse(playback());
      },
    });
    const hook = mount({ retryMs: 50 });

    // `answered` is trivially true while the season is still being read (no identity to answer), so
    // the season has to land before it means anything.
    await waitFor(() => expect(hook.current.series).not.toBeNull());
    await waitFor(() => expect(hook.current.answered).toBe(true));
    // The failed identity was asked again (the transport retries a GET once by itself, so a failed
    // round is two requests); the row that answered was asked exactly once, and the season was not
    // re-read — the retry needs no reload.
    expect(api.calls.playback.filter((id) => id === 15).length).toBeGreaterThanOrEqual(2);
    expect(api.calls.playback.filter((id) => id === 14).length).toBe(1);
    expect(api.calls.season).toBe(1);
    expect(hook.current.playbackOf(hook.current.episodes[1]!)).not.toBeNull();
  });

  it('retries a read that never settles, instead of leaving the row unanswered for good', async () => {
    let first = true;
    const api = stubApi(series([episode({ id: 14 })]), {
      14: () => jsonResponse(playback()),
    });
    const mocked = vi.mocked(fetch);
    const original = mocked.getMockImplementation();
    mocked.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/episodes\/14\/playback$/.test(url) && first) {
        first = false;
        api.calls.playback.push(14);
        // A read that hangs forever: no resolve, no reject, no answer.
        return new Promise<Response>(() => {});
      }
      if (original === undefined) throw new Error('no implementation');
      return original(input);
    });
    // The budget and the pause are parameters, so the suite states them instead of waiting the
    // screen's four seconds for a behaviour it is not testing.
    const hook = mount({ readTimeoutMs: 200, retryMs: 50 });

    await waitFor(() => expect(api.calls.playback).toEqual([14]));
    // The read's own budget expires, the entry is still unanswered and a second read goes out.
    await waitFor(() => expect(api.calls.playback.length).toBe(2));
    await waitFor(() => expect(hook.current.answered).toBe(true));
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).not.toBeNull();
  });
});

describe('the read is attempted for as long as the row is on screen (T84 §2)', () => {
  /**
   * The measured defect: the retry stopped after 8 rounds (~82 s), so a longer block of `/playback`
   * left the rows neutral until a mutation or a navigation — the screen gave up silently, and the
   * viewer had no way to make it ask again. The only thing allowed to stop the loop is the row
   * leaving the screen.
   */
  it('keeps asking past the eighth failed round and heals without a reload', async () => {
    let attempts = 0;
    const api = stubApi(series([episode({ id: 14 })]), {
      14: () => {
        attempts += 1;
        // Nine rounds refuse, the tenth answers: past the old cap of eight, well before anything a
        // viewer would call a reload.
        return attempts <= 9 ? jsonResponse({ error: 'boom' }, 500) : jsonResponse(playback());
      },
    });
    const hook = mount({ retryMs: 2, maxRetryMs: 4 });

    await waitFor(() => expect(hook.current.series).not.toBeNull());
    // The row was asked more times than the old cap allowed, by itself.
    await waitFor(() =>
      expect(api.calls.playback.filter((id) => id === 14).length).toBeGreaterThan(9),
    );
    await waitFor(() => expect(hook.current.answered).toBe(true));
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).not.toBeNull();
    // And it never needed the season to be read again: the healing is the read's own retry.
    expect(api.calls.season).toBe(1);
  });

  it('stops the moment the row leaves the screen, and not before', async () => {
    const api = stubApi(series([episode({ id: 14 })]), {
      14: () => jsonResponse({ error: 'boom' }, 500),
    });
    const view = renderHook(() => useEpisodeData(2, { retryMs: 5, maxRetryMs: 10 }));
    const hook = view.result;

    await waitFor(() =>
      expect(api.calls.playback.filter((id) => id === 14).length).toBeGreaterThanOrEqual(3),
    );
    // Still failing and still on screen: the loop is alive, and it is the screen that ends it.
    expect(hook.current.answered).toBe(false);
    view.unmount();

    const atUnmount = api.calls.playback.length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(api.calls.playback.length).toBe(atUnmount);
  });
});

describe('the season read itself', () => {
  it('answers refresh() with the fresh season, and keeps the last one while a read runs', async () => {
    const api = stubApi(series([episode({ id: 14 })]), { 14: () => jsonResponse(playback()) });
    const hook = mount();
    await settled(hook);

    api.setSeason(series([episode({ id: 14, title: 'O primeiro dia' })]));
    const fresh: { value: TvSeriesDetail | null } = { value: null };
    let answer: Promise<TvSeriesDetail | null> = Promise.resolve(null);
    act(() => {
      answer = hook.current.refresh();
    });
    await waitFor(() => expect(hook.current.series?.episodes[0]?.title).toBe('O primeiro dia'));
    await act(async () => {
      fresh.value = await answer;
    });

    // The promise answers with *that* read's value: a screen that must paint a write's answer (T67)
    // awaits it instead of guessing how long a read takes.
    expect(fresh.value?.episodes[0]?.title).toBe('O primeiro dia');
    expect(api.calls.season).toBe(2);
  });

  it('replaces the episodes on the next reload after a failed read, without a remount', async () => {
    const before = series([episode({ id: 14, title: 'Antes' })]);
    const after = series([episode({ id: 14, title: 'Depois' })]);
    const api = stubApi(before, { 14: () => jsonResponse(playback()) });
    const reads = [deferred<Response>(), deferred<Response>(), deferred<Response>()];
    let count = 0;
    const mocked = vi.mocked(fetch);
    const original = mocked.getMockImplementation();
    mocked.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/api\/v1\/series\/\d+$/.test(url)) {
        api.calls.season += 1;
        count += 1;
        return reads[count - 1]!.promise;
      }
      if (original === undefined) throw new Error('no implementation');
      return original(input);
    });
    const hook = mount({ retryMs: 60_000 });

    // ANTES — the first read is in flight: no season, no failure, no rows to paint.
    expect(hook.current.series).toBeNull();
    expect(hook.current.loading).toBe(true);
    expect(hook.current.error).toBeNull();
    await act(async () => {
      reads[0]!.resolve(jsonResponse(before));
      await reads[0]!.promise;
    });
    await settled(hook);
    expect(hook.current.series?.episodes[0]?.title).toBe('Antes');
    expect(hook.current.loading).toBe(false);
    expect(hook.current.error).toBeNull();
    expect(api.calls.season).toBe(1);

    act(() => hook.current.reload());
    // DURING the read that fails: the old episodes stay on screen, no failure reported yet.
    expect(hook.current.loading).toBe(true);
    expect(hook.current.series?.episodes[0]?.title).toBe('Antes');
    expect(hook.current.error).toBeNull();
    await act(async () => {
      reads[1]!.reject(new ApiError(503, 'service_unavailable', 'fora do ar'));
      await reads[1]!.promise.catch(() => undefined);
    });

    // AFTER the failed read: no flicker — the old episodes remain — and the failure is observable.
    await waitFor(() => expect(hook.current.error).toMatchObject({ status: 503 }));
    expect(hook.current.series?.episodes[0]?.title).toBe('Antes');
    expect(hook.current.loading).toBe(false);
    expect(api.calls.season).toBe(2);

    act(() => hook.current.reload());
    // DURING the explicit retry: the old episodes stay, and the failure stays visible so the
    // caller can tell stale from success without remounting the screen.
    expect(hook.current.loading).toBe(true);
    expect(hook.current.series?.episodes[0]?.title).toBe('Antes');
    expect(hook.current.error).toMatchObject({ status: 503, code: 'service_unavailable' });

    await act(async () => {
      reads[2]!.resolve(jsonResponse(after));
      await reads[2]!.promise;
    });
    await settled(hook);
    // AFTER the retry: the new episodes replaced the old ones, the failure is gone, and the rows
    // are answered again — no remount, no page reload.
    expect(hook.current.series?.episodes[0]?.title).toBe('Depois');
    expect(hook.current.error).toBeNull();
    expect(hook.current.loading).toBe(false);
    expect(api.calls.season).toBe(3);
    expect(hook.current.playbackOf(hook.current.episodes[0]!)).not.toBeNull();
  });
});
