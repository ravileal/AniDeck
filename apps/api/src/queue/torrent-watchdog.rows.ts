/**
 * The row rules of the watchdog's periodic pass, apart from the pass itself.
 *
 * They were at the bottom of `torrent-watchdog.service.ts` until the orphan reconciliation needed
 * room in it (T-orphan): the rules are pure comparisons over a row and a clock, so they belong in
 * a module the spec can read without building the service.
 */
import type { QueueItem } from '../db/types.js';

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

/** One error as a log line: the message, never `[object Object]`. */
export const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
