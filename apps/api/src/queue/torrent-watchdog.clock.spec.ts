import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { HubActivityPort } from '../common/hub-activity.port.js';
import { TorrentWatchdogClock, TORRENT_WATCHDOG_ACTIVITY } from './torrent-watchdog.clock.js';

/**
 * T28.5 — the api's side of the hub clock: it asks for a state once, remembers only what the hub
 * accepted, refuses to wake a disabled watchdog, and a failing hub costs a retry, never an exception.
 */

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({ torrentWatchdog: true, ...overrides }) as unknown as AppConfig;

const build = (accepted = true, overrides: Partial<AppConfig> = {}) => {
  const setActive = vi.fn(async () => accepted);
  const port = { setActive } as unknown as HubActivityPort;
  const clock = new TorrentWatchdogClock(port, config(overrides));
  return { clock, setActive };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TorrentWatchdogClock', () => {
  it('resumes the activity once, however many rows are queued', async () => {
    const { clock, setActive } = build();

    await clock.wake();
    await clock.wake();
    await clock.wake();

    expect(setActive).toHaveBeenCalledTimes(1);
    expect(setActive).toHaveBeenCalledWith(TORRENT_WATCHDOG_ACTIVITY, true);
    expect(clock.known).toBe(true);
  });

  it('pauses the activity once and remembers it', async () => {
    const { clock, setActive } = build();

    await clock.wake();
    await clock.sleep();
    await clock.sleep();

    expect(setActive).toHaveBeenCalledTimes(2);
    expect(setActive).toHaveBeenLastCalledWith(TORRENT_WATCHDOG_ACTIVITY, false);
    expect(clock.known).toBe(false);
  });

  it('never wakes a disabled watchdog but still pauses it', async () => {
    const { clock, setActive } = build(true, { torrentWatchdog: false });

    await clock.wake();
    expect(setActive).not.toHaveBeenCalled();

    await clock.sleep();
    expect(setActive).toHaveBeenCalledWith(TORRENT_WATCHDOG_ACTIVITY, false);
  });

  it('does not remember a state the hub refused, so the next call retries', async () => {
    const { clock, setActive } = build(false);

    await clock.wake();
    expect(clock.known).toBeNull();

    await clock.wake();
    expect(setActive).toHaveBeenCalledTimes(2);
  });
});
