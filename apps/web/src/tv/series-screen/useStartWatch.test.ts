import { act, renderHook } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackDTO } from '../../api/types';
import type { TvEpisodeRow } from '../episode/row';
import type { WatchWait } from '../episode/useWatchWait';
import { watchEpisode } from '../tvSeriesApi';
import { useStartWatch } from './useStartWatch';

/**
 * A1/A5 and the direct contract of the watch's first half (spec 03, items 1 and 2).
 *
 * `useEpisodeActions` owns the token and the `cancelOwns` predicate; `useStartWatch` is where they
 * are read. The question here is never "did the POST land" but "did a continuation of a POST that
 * landed after the row changed hands still write or open the player". Every case is measured at
 * three points: the wait open (ANTES), the takeover while the POST is still in flight (DURANTE),
 * and the late answer/callback (DEPOIS) — each with what must exist and what must not.
 */

const HASH = '0123456789abcdef0123456789abcdef01234567';

vi.mock('../tvSeriesApi', () => ({ watchEpisode: vi.fn() }));

const watch = vi.mocked(watchEpisode);

const playable = (): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 0,
  title: 'S04E01',
  hls_url: null,
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'http://player.local:8498/watch?token=sekret',
  playerBaseUrl: 'http://player.local:8498',
  playerToken: 'sekret',
});

/** The answer a `POST …/watch` gives when the download has not mounted a player yet. */
const waitingAnswer = (): unknown => ({
  queueItemId: 'queue-1',
  playback: { ...playable(), mode: 'none', hash: null, file_index: null, reason: 'no_download' },
});

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: 'S01E01',
    season: 1,
    number: 1,
    episodeId: 14,
    card: { kind: 'missing' },
    answer: null,
    ...overrides,
  }) as unknown as TvEpisodeRow;

interface SetupOptions {
  blocked?: (key: string) => boolean;
  captureToken?: (key: string) => number;
  tokenIs?: (key: string, token: number) => boolean;
  alive?: { current: boolean };
  removingRef?: { current: string | null };
}

const setup = (overrides: SetupOptions = {}) => {
  const options = {
    seriesId: 7,
    alive: overrides.alive ?? { current: true },
    stopPolling: vi.fn(),
    beginWait: vi.fn() as unknown as WatchWait['begin'],
    setPending: vi.fn(),
    openPlayer: vi.fn(),
    removingRef: overrides.removingRef ?? { current: null as string | null },
    blocked: overrides.blocked ?? vi.fn(() => false),
    captureToken: overrides.captureToken ?? vi.fn(() => 1),
    tokenIs: overrides.tokenIs ?? vi.fn(() => true),
  };
  return { ...options, hook: renderHook(() => useStartWatch(options)) };
};

/** A POST whose answer the test decides when to deliver. */
const deferredPost = (answer: unknown): { promise: Promise<unknown>; answer: () => void } => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, answer: () => resolve(answer) };
};

beforeEach(() => {
  watch.mockReset();
});

describe('useStartWatch — cancel/removal against a late POST answer (A1/A5)', () => {
  it('a playable answer landing after a confirmed cancel does not open the player', async () => {
    const post = deferredPost({ playback: playable() });
    watch.mockReturnValueOnce(post.promise as never);
    const screen = setup();

    // ANTES: the POST is in flight, the spinner is on the row, nothing has opened.
    let writing!: Promise<void>;
    act(() => {
      writing = screen.hook.result.current(row());
    });
    expect(screen.setPending).toHaveBeenCalledWith({
      key: 'S01E01',
      phase: 'queuing',
      action: 'watch',
      message: 'Preparando o player…',
    });
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.beginWait).not.toHaveBeenCalled();
    expect(screen.stopPolling).toHaveBeenCalledTimes(1);

    // DURANTE: cancel confirms and bumps the token while the POST is still unanswered.
    vi.mocked(screen.blocked).mockImplementation(() => true);
    vi.mocked(screen.tokenIs).mockImplementation(() => false);
    await act(async () => {
      post.answer();
      await writing;
    });
    expect(watch).toHaveBeenCalledTimes(1);
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.beginWait).not.toHaveBeenCalled();
    expect(screen.setPending).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'waiting' }),
    );

    // DEPOIS: lifting the guards later does not retroactively open the player or write the row.
    vi.mocked(screen.blocked).mockImplementation(() => false);
    vi.mocked(screen.tokenIs).mockImplementation(() => true);
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.beginWait).not.toHaveBeenCalled();
    expect(screen.setPending).toHaveBeenCalledTimes(1);
  });

  it('a playable callback delivered after the row was taken does not open the player', async () => {
    watch.mockResolvedValueOnce(waitingAnswer() as never);
    let onPlayable!: (playback: PlaybackDTO) => void;
    const screen = setup();
    // `beginWait` is a spy on the options object; capture the callback the hook hands it.
    vi.mocked(screen.beginWait).mockImplementation((_target, callback) => {
      onPlayable = callback;
    });

    // ANTES: the POST answered "not yet", so the wait is open and the row says `waiting`.
    await act(async () => {
      await screen.hook.result.current(row());
    });
    expect(screen.setPending).toHaveBeenLastCalledWith({
      key: 'S01E01',
      phase: 'waiting',
      action: 'watch',
      message: 'Preparando o player…',
    });
    expect(typeof onPlayable).toBe('function');
    expect(screen.openPlayer).not.toHaveBeenCalled();

    // DURANTE: cancel owns the row while the wait is still open.
    vi.mocked(screen.blocked).mockImplementation(() => true);
    vi.mocked(screen.tokenIs).mockImplementation(() => false);
    act(() => onPlayable(playable()));
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'waiting' }),
    );

    // DEPOIS: a stale token and an unmounted screen both refuse the same callback.
    vi.mocked(screen.blocked).mockImplementation(() => false);
    act(() => onPlayable(playable()));
    expect(screen.openPlayer).not.toHaveBeenCalled();
    vi.mocked(screen.tokenIs).mockImplementation(() => true);
    screen.alive.current = false;
    act(() => onPlayable(playable()));
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.setPending).toHaveBeenCalledTimes(2);
  });

  it('a removal taking the row during the wait leaves the player closed', async () => {
    watch.mockResolvedValueOnce(waitingAnswer() as never);
    let onPlayable!: (playback: PlaybackDTO) => void;
    const removingRef = { current: null as string | null };
    const screen = setup({ removingRef });
    vi.mocked(screen.beginWait).mockImplementation((_target, callback) => {
      onPlayable = callback;
    });

    // ANTES: the wait is open for a row nobody is removing.
    await act(async () => {
      await screen.hook.result.current(row());
    });
    expect(removingRef.current).toBeNull();
    expect(screen.beginWait).toHaveBeenCalledTimes(1);
    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'waiting' }),
    );
    expect(screen.openPlayer).not.toHaveBeenCalled();

    // DURANTE: the removal takes the row; the guard is consulted and the player stays shut.
    removingRef.current = 'S01E01';
    vi.mocked(screen.blocked).mockImplementation(() => true);
    act(() => onPlayable(playable()));
    expect(screen.blocked).toHaveBeenCalledWith('S01E01');
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.setPending).not.toHaveBeenCalledWith(null);

    // DEPOIS: a late callback still cannot open or write over a row that is leaving.
    act(() => onPlayable(playable()));
    expect(screen.beginWait).toHaveBeenCalledTimes(1);
    expect(screen.setPending).toHaveBeenCalledTimes(2);
    expect(screen.openPlayer).not.toHaveBeenCalled();
  });
});

describe('useStartWatch — failure and identity guards', () => {
  it('spec 58: a watch answer whose playback is not ready never opens the player', async () => {
    // enabled:true but the reason still names an unready file: not ready to open.
    watch.mockResolvedValueOnce({
      status: 200,
      queueItemId: null,
      state: null,
      timedOut: false,
      playback: { ...playable(), reason: 'library_file,player_unverified' },
    } as never);
    const screen = setup();

    await act(async () => {
      await screen.hook.result.current(row());
    });
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.beginWait).toHaveBeenCalledTimes(1);
    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: 'S01E01', phase: 'waiting', action: 'watch' }),
    );
  });

  it('spec 58 M-5: a suffixed player_refused reason token closes the watch wait', async () => {
    watch.mockResolvedValueOnce({
      status: 200,
      queueItemId: null,
      state: null,
      timedOut: false,
      playback: { ...playable(), reason: 'library_file,player_refused:outside_library' },
    } as never);
    const screen = setup();

    await act(async () => {
      await screen.hook.result.current(row());
    });
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.beginWait).toHaveBeenCalledTimes(1);
    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: 'S01E01', phase: 'waiting', action: 'watch' }),
    );
  });

  it('a failed POST names the reason only while the row is still owned', async () => {
    watch.mockRejectedValueOnce(new Error('api fora'));
    const screen = setup();

    // ANTES: the row is ready, with no pending line and no player.
    expect({
      pending: screen.setPending.mock.calls.length,
      opened: screen.openPlayer.mock.calls.length,
    }).toEqual({
      pending: 0,
      opened: 0,
    });
    expect(screen.setPending).not.toHaveBeenCalled();

    // DURANTE: the API failed and the row was not taken.
    await act(async () => {
      await screen.hook.result.current(row());
    });
    expect(screen.setPending).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'error', detail: expect.any(String) }),
    );
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.beginWait).not.toHaveBeenCalled();

    // DEPOIS: only the queuing and error lines; no player and no wait were started.
    expect(screen.setPending).toHaveBeenCalledTimes(2);
    expect(screen.openPlayer).not.toHaveBeenCalled();
    expect(screen.beginWait).not.toHaveBeenCalled();
  });
});

/** Source-level ratchet for the two execution-hygiene items with no observable DOM of their own. */
describe('useEpisodeActions — execution hygiene', () => {
  const SOURCE = [
    'src/tv/series-screen/useEpisodeActions.ts',
    'apps/web/src/tv/series-screen/useEpisodeActions.ts',
  ]
    .map((relative) => resolve(process.cwd(), relative))
    .find((candidate) => existsSync(candidate));
  const source = (): string => (SOURCE === undefined ? '' : readFileSync(SOURCE, 'utf8'));

  it('uses one real abort signal and real deps, never four dead controllers or fake deps', () => {
    expect(SOURCE).toBeDefined();
    expect(source()).not.toContain('new AbortController().signal');
    expect(source()).not.toContain('undefined as never');
    expect(source()).toContain('.abort()');
  });

  it('writes through the shared intent registry instead of a parallel set of factories', () => {
    expect(source()).toContain('buildEpisodeIntentRegistry');
    expect(source()).not.toMatch(
      /create(?:Watch|Download|CancelDownload|Retry|Monitor|Unmonitor)Action/,
    );
  });
});
