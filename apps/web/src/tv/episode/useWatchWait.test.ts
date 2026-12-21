import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueStreamHandlers } from '../../api/queueStream';
import type { PlaybackDTO } from '../../api/types';
import {
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_STALL_MESSAGE,
} from '../focus/series/watch';
import type { TvDownloadSnapshot } from '../tvSeriesApi';
import { useWatchWait } from './useWatchWait';

/**
 * The second half of "assistir enquanto baixa" (spec 03, item 2): one wait owns one stream, two
 * timers and one token. Second `begin` replaces the first, `stop`/unmount close everything, a
 * `ready` answer with no mountable target stays on the fallback, a failed fallback is silence (not a
 * failure), and the 2 min budget measures silence, not wall time.
 */

const spies = vi.hoisted(() => ({
  openQueueStream: vi.fn(),
  fetchDownloadSnapshot: vi.fn(),
  fetchEpisodePlayback: vi.fn(),
}));

vi.mock('../../api/queueStream', () => ({ openQueueStream: spies.openQueueStream }));
vi.mock('../tvSeriesApi', () => ({
  fetchDownloadSnapshot: spies.fetchDownloadSnapshot,
  fetchEpisodePlayback: spies.fetchEpisodePlayback,
}));

const HASH = '0123456789abcdef0123456789abcdef01234567';

const snapshot = (state: TvDownloadSnapshot['state'], hasFile = false): TvDownloadSnapshot => ({
  state,
  phase: null,
  hasFile,
  lastError: null,
  prepareError: null,
});

const playable = (): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 0,
  title: 'S04E01',
  hls_url: null,
  subtitle: { state: 'live', source: 'none', translated: false, track: null },
  playerUrl: 'http://player.local:8498/watch?token=sekret',
  playerBaseUrl: 'http://player.local:8498',
  playerToken: 'sekret',
});

const target = { key: 'S01E01', episodeId: 14, season: 1, number: 1 };
const nextTarget = { key: 'S01E02', episodeId: 15, season: 1, number: 2 };

interface StreamRecord {
  handlers: QueueStreamHandlers;
  closed: boolean;
}

let streams: StreamRecord[] = [];

const setup = () => {
  const onFailure = vi.fn();
  const alive = { current: true };
  const hook = renderHook(() => useWatchWait({ seriesId: 7, alive, onFailure }));
  return { ...hook, alive, onFailure };
};

beforeEach(() => {
  vi.useFakeTimers();
  streams = [];
  spies.openQueueStream.mockReset().mockImplementation((handlers: QueueStreamHandlers) => {
    const record: StreamRecord = { handlers, closed: false };
    streams.push(record);
    return () => {
      record.closed = true;
    };
  });
  spies.fetchDownloadSnapshot.mockReset().mockResolvedValue(snapshot('downloading'));
  spies.fetchEpisodePlayback.mockReset().mockResolvedValue(playable());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useWatchWait — one wait at a time', () => {
  it('a second begin replaces the first: the old stream and its callback are dead', async () => {
    const screen = setup();
    const firstPlayable = vi.fn();
    const secondPlayable = vi.fn();

    // ANTES: the first wait owns a live stream and its initial read.
    act(() => screen.result.current.begin(target, firstPlayable));
    await act(async () => {});
    expect(streams).toHaveLength(1);
    expect(streams[0]?.closed).toBe(false);
    expect(spies.fetchDownloadSnapshot).toHaveBeenCalledTimes(1);

    // DURANTE: a second begin closes the first stream and installs a new token.
    act(() => screen.result.current.begin(nextTarget, secondPlayable));
    await act(async () => {});
    expect(streams).toHaveLength(2);
    expect(streams[0]?.closed).toBe(true);
    expect(streams[1]?.closed).toBe(false);

    // DEPOIS: only the new wait's fallback can read and open a player.
    spies.fetchDownloadSnapshot.mockResolvedValue(snapshot('imported', true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS);
    });
    expect(spies.fetchEpisodePlayback).toHaveBeenCalledTimes(1);
    expect(spies.fetchEpisodePlayback).toHaveBeenCalledWith(15);
    expect(firstPlayable).not.toHaveBeenCalled();
    expect(secondPlayable).toHaveBeenCalledTimes(1);
    expect(screen.onFailure).not.toHaveBeenCalled();
  });

  it('stop and unmount close the stream and leave the timers silent', async () => {
    const screen = setup();
    const onPlayable = vi.fn();

    // ANTES: one wait, one subscription, timers armed.
    act(() => screen.result.current.begin(target, onPlayable));
    await act(async () => {});
    expect(streams).toHaveLength(1);
    expect(streams[0]?.closed).toBe(false);

    // DURANTE: `stop` closes the subscription.
    act(() => screen.result.current.stop());
    expect(streams[0]?.closed).toBe(true);
    expect(onPlayable).not.toHaveBeenCalled();

    // DEPOIS: neither timer can fetch or fail after the stop.
    spies.fetchDownloadSnapshot.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_POLL_TIMEOUT_MS + WATCH_FALLBACK_POLL_MS * 2);
    });
    expect(spies.fetchDownloadSnapshot).not.toHaveBeenCalled();
    expect(screen.onFailure).not.toHaveBeenCalled();
    expect(streams[0]?.closed).toBe(true);

    // The same close happens on unmount, without an explicit stop.
    const unmounted = setup();
    act(() => unmounted.result.current.begin(nextTarget, vi.fn()));
    await act(async () => {});
    expect(streams[1]?.closed).toBe(false);
    unmounted.unmount();
    expect(streams[1]?.closed).toBe(true);
  });
});

describe('useWatchWait — readiness, fallback failures and the silence budget', () => {
  it('a ready answer with no player target keeps waiting on the fallback', async () => {
    const ready = snapshot('imported', true);
    spies.fetchDownloadSnapshot.mockResolvedValue(ready);
    spies.fetchEpisodePlayback.mockResolvedValue({
      ...playable(),
      mode: 'none',
      hash: null,
      file_index: null,
    });
    const onPlayable = vi.fn();
    const screen = setup();

    // ANTES: the fixture really is a row with its file, and no wait/read/stream exists yet.
    expect(ready).toMatchObject({ state: 'imported', hasFile: true });
    expect(streams).toHaveLength(0);
    act(() => screen.result.current.begin(target, onPlayable));
    await act(async () => {});

    // DURANTE: the row is ready but `/playback` has nothing to mount; no player, no failure.
    expect(spies.fetchEpisodePlayback).toHaveBeenCalledTimes(1);
    expect(onPlayable).not.toHaveBeenCalled();
    expect(screen.onFailure).not.toHaveBeenCalled();
    expect(streams[0]?.closed).toBe(false);

    // DEPOIS: the fallback notices the playback that finally mounted and ends the wait.
    spies.fetchEpisodePlayback.mockResolvedValue(playable());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS);
    });
    expect(onPlayable).toHaveBeenCalledTimes(1);
    expect(streams[0]?.closed).toBe(true);
    expect(screen.onFailure).not.toHaveBeenCalled();
  });

  it('spec 58: has_file/imported alone never opens; an unverified/unavailable answer keeps waiting', async () => {
    spies.fetchDownloadSnapshot.mockResolvedValue(snapshot('imported', true));
    // A contradictory answer claiming enabled:true while still naming an unverified/refused file is
    // not ready to open: only a ready playback may mount the player.
    spies.fetchEpisodePlayback.mockResolvedValue({
      ...playable(),
      reason: 'library_file,player_unverified',
    });
    const onPlayable = vi.fn();
    const screen = setup();

    act(() => screen.result.current.begin(target, onPlayable));
    await act(async () => {});
    expect(spies.fetchDownloadSnapshot).toHaveBeenLastCalledWith(7, 1, 1);
    expect(spies.fetchEpisodePlayback).toHaveBeenCalledTimes(1);
    expect(spies.fetchEpisodePlayback).toHaveBeenCalledWith(14);
    expect(onPlayable).not.toHaveBeenCalled();
    expect(screen.onFailure).not.toHaveBeenCalled();
    expect(streams[0]?.closed).toBe(false);

    // When the player finally confirms ready (no unverified/refused reason), the wait opens once.
    spies.fetchEpisodePlayback.mockResolvedValue(playable());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS);
    });
    expect(onPlayable).toHaveBeenCalledTimes(1);
    expect(streams[0]?.closed).toBe(true);
  });

  it('a failed fallback poll is silence, not the end of the wait', async () => {
    spies.fetchDownloadSnapshot
      .mockResolvedValueOnce(snapshot('downloading'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(snapshot('imported', true));
    const onPlayable = vi.fn();
    const screen = setup();

    // ANTES: the initial read answered, the fallback clock is armed.
    act(() => screen.result.current.begin(target, onPlayable));
    await act(async () => {});
    expect(spies.fetchDownloadSnapshot).toHaveBeenCalledTimes(1);
    expect(streams[0]?.closed).toBe(false);
    expect(screen.onFailure).not.toHaveBeenCalled();
    expect(onPlayable).not.toHaveBeenCalled();

    // DURANTE: the fallback read fails; the poll ran, but the wait stays open and re-arms.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS);
    });
    expect(spies.fetchDownloadSnapshot).toHaveBeenCalledTimes(2);
    expect(streams[0]?.closed).toBe(false);
    expect(screen.onFailure).not.toHaveBeenCalled();
    expect(onPlayable).not.toHaveBeenCalled();

    // DEPOIS: the next fallback read succeeds and opens the player once, without a failure.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS);
    });
    expect(onPlayable).toHaveBeenCalledTimes(1);
    expect(spies.fetchEpisodePlayback).toHaveBeenCalledTimes(1);
    expect(streams[0]?.closed).toBe(true);
    expect(screen.onFailure).not.toHaveBeenCalled();
  });

  it('two minutes of silence ends the wait with the stall sentence and no extra read', async () => {
    spies.fetchDownloadSnapshot.mockRejectedValue(new Error('offline'));
    const onPlayable = vi.fn();
    const screen = setup();
    const startedAt = Date.now();

    // ANTES: the wait is open; a live stream keeps the slow fallback out of the way.
    act(() => screen.result.current.begin(target, onPlayable));
    await act(async () => {});
    act(() => streams[0]?.handlers.onState?.('live'));
    expect(streams[0]?.closed).toBe(false);
    expect(spies.fetchDownloadSnapshot).toHaveBeenCalledTimes(1);
    expect(screen.onFailure).not.toHaveBeenCalled();
    expect(onPlayable).not.toHaveBeenCalled();

    // DURANTE: the clock is one millisecond short of the budget and still has no verdict.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_POLL_TIMEOUT_MS - 1);
    });
    expect(Date.now() - startedAt).toBe(WATCH_POLL_TIMEOUT_MS - 1);
    expect(screen.onFailure).not.toHaveBeenCalled();
    expect(onPlayable).not.toHaveBeenCalled();
    expect(streams[0]?.closed).toBe(false);

    // DEPOIS: the budget fires once; the sentence is the row's, the stream is closed, no poll ran.
    const reads = spies.fetchDownloadSnapshot.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.onFailure).toHaveBeenCalledTimes(1);
    expect(screen.onFailure).toHaveBeenCalledWith('S01E01', WATCH_STALL_MESSAGE);
    expect(streams[0]?.closed).toBe(true);
    expect(spies.fetchDownloadSnapshot).toHaveBeenCalledTimes(reads);
    expect(spies.fetchEpisodePlayback).not.toHaveBeenCalled();
    expect(onPlayable).not.toHaveBeenCalled();
  });
});
