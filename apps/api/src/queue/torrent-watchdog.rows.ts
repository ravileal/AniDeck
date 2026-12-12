/**
 * The row rules of the watchdog's periodic pass, apart from the pass itself.
 *
 * They were at the bottom of `torrent-watchdog.service.ts` until the orphan reconciliation needed
 * room in it (T-orphan): the rules are pure comparisons over a row and a clock, so they belong in
 * a module the spec can read without building the service.
 */
import type { QueueItem } from '../db/types.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';

/** The two states a torrent can be judged in; `queued` has not reached the client yet. */
export const WATCHDOG_STATES = ['published', 'downloading'] as const;

/**
 * A torrent the user paused (T43) is never judged: it is stopped on purpose, so its "no peers" is
 * the user's decision and not a dead swarm. Without this the pause would become a swap — or a
 * `failed` row — within `strikes × 60 s`.
 */
export const isPaused = (row: Pick<QueueItem, 'pausedAt'>): boolean =>
  row.pausedAt !== null && row.pausedAt !== undefined;

/**
 * The rows worth a probe: in the two judged states, with an infohash, not paused by the user, and
 * old enough that its absence of peers is a fact rather than an early verdict.
 */
export const dueRows = (
  rows: readonly QueueItem[],
  now: Date,
  minAgeSeconds: number,
): QueueItem[] => {
  const minAgeMs = minAgeSeconds * 1_000;
  const nowMs = now.getTime();

  return rows.filter((row) => {
    if (!(WATCHDOG_STATES as readonly string[]).includes(row.state)) return false;
    if (row.infoHash === null || row.infoHash.trim() === '') return false;
    if (isPaused(row)) return false;
    const createdAt = Date.parse(row.createdAt);
    if (!Number.isFinite(createdAt)) return false;
    return nowMs - createdAt >= minAgeMs;
  });
};

/**
 * Seconds without a byte before a download counts as stalled (S56).
 *
 * The documented "good speed" line for the watchdog: a probe that still says `healthy` but
 * reports `rateDownload` 0 with `idleSeconds` at or past this threshold is not moving, so it
 * accrues strikes like a bad verdict. Five minutes matches the probe fixtures (idle 515s+) and
 * stays well above one watchdog pass, so a single slow poll never accuses a torrent.
 */
export const STALLED_IDLE_SECONDS = 300;

/** A download the probe has not seen move for `STALLED_IDLE_SECONDS`, whatever its verdict word. */
export const isStalledDownload = (
  health: Pick<TorrentHealth, 'verdict' | 'percent' | 'rateDownload' | 'idleSeconds'>,
): boolean =>
  health.verdict !== 'complete' &&
  health.percent < 100 &&
  health.rateDownload <= 0 &&
  health.idleSeconds >= STALLED_IDLE_SECONDS;

/** One error as a log line: the message, never `[object Object]`. */
export const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
