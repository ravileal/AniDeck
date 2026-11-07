import { describe, expect, it } from 'vitest';
import type { QueueItem } from './entities.js';
import { DomainError, InvalidTransitionError } from './errors.js';
import {
  applyTransition,
  CANCELLED_BY_USER,
  cancelQueueItem,
  UNKNOWN_ERROR,
} from './queue-item.js';
import { canTransition, QUEUE_STATES, type QueueState } from './queue-state.js';

const T0 = '2026-10-30T03:00:00.000Z';
const T1 = '2026-10-30T03:05:00.000Z';
const HASH = '0123456789abcdef0123456789abcdef01234567';

const makeItem = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: '5f1b8a3e-6d4c-4f8e-9a1b-2c3d4e5f6a7b',
  seriesId: 12,
  releaseId: 34,
  season: 1,
  episodes: [3],
  magnet: `magnet:?xt=urn:btih:${HASH}`,
  torrentUrl: null,
  infoHash: HASH,
  state: 'queued',
  attempts: 0,
  lastError: null,
  createdAt: T0,
  updatedAt: T0,
  transitions: [],
  ...overrides,
});

const context = (at = T1, eventId: number | null = 7) => ({ at, eventId });

describe('applyTransition', () => {
  it('walks the happy path queued -> published -> downloading -> importing -> imported', () => {
    const steps: QueueState[] = ['published', 'downloading', 'importing', 'imported'];
    let item = makeItem();
    let at = T0;

    for (const [index, to] of steps.entries()) {
      at = `2026-10-30T03:0${index}:00.000Z`;
      const next = applyTransition(item, to, { at, eventId: index + 1 });

      expect(next.state).toBe(to);
      expect(next.updatedAt).toBe(at);
      expect(next.attempts).toBe(0);
      expect(next.lastError).toBeNull();
      expect(next.transitions).toHaveLength(index + 1);
      item = next;
    }

    expect(item.transitions.map((t) => t.to)).toEqual(steps);
    expect(item.transitions.map((t) => t.eventId)).toEqual([1, 2, 3, 4]);
    expect(item.transitions.map((t) => t.at)).toEqual([
      '2026-10-30T03:00:00.000Z',
      '2026-10-30T03:01:00.000Z',
      '2026-10-30T03:02:00.000Z',
      '2026-10-30T03:03:00.000Z',
    ]);
    expect(item.transitions[0]).toEqual({
      from: 'queued',
      to: 'published',
      eventId: 1,
      at: '2026-10-30T03:00:00.000Z',
    });
  });

  it('returns a new object and never mutates the input', () => {
    const item = makeItem();
    const next = applyTransition(item, 'published', context());

    expect(next).not.toBe(item);
    expect(item.state).toBe('queued');
    expect(item.updatedAt).toBe(T0);
    expect(item.transitions).toEqual([]);
    expect(item.attempts).toBe(0);
    // The history array is copy-on-write: sharing it would let a later transition rewrite the past.
    expect(next.transitions).not.toBe(item.transitions);
  });

  it('keeps every non-pipeline field untouched', () => {
    const item = makeItem({ attempts: 3, lastError: 'previous_failure' });
    const next = applyTransition(item, 'published', context());

    expect(next.id).toBe(item.id);
    expect(next.seriesId).toBe(item.seriesId);
    expect(next.releaseId).toBe(item.releaseId);
    expect(next.season).toBe(item.season);
    expect(next.episodes).toBe(item.episodes);
    expect(next.magnet).toBe(item.magnet);
    expect(next.torrentUrl).toBe(item.torrentUrl);
    expect(next.infoHash).toBe(item.infoHash);
    expect(next.createdAt).toBe(item.createdAt);
    // A success path clears the stale reason and leaves the retry counter alone.
    expect(next.lastError).toBeNull();
    expect(next.attempts).toBe(3);
  });

  it('sets lastError and keeps attempts when the move fails', () => {
    const item = makeItem({ state: 'downloading', attempts: 1 });
    const next = applyTransition(item, 'failed', {
      at: T1,
      eventId: 9,
      error: 'no_video_files',
    });

    expect(next.state).toBe('failed');
    expect(next.lastError).toBe('no_video_files');
    expect(next.attempts).toBe(1);
    expect(next.transitions.at(-1)).toEqual({
      from: 'downloading',
      to: 'failed',
      eventId: 9,
      at: T1,
    });
  });

  it('sets lastError on a cancel edge', () => {
    const cancelled = applyTransition(makeItem({ state: 'downloading' }), 'cancelled', {
      at: T1,
      eventId: 9,
      error: CANCELLED_BY_USER,
    });

    expect(cancelled.state).toBe('cancelled');
    expect(cancelled.lastError).toBe(CANCELLED_BY_USER);
    expect(cancelled.transitions.at(-1)).toEqual({
      from: 'downloading',
      to: 'cancelled',
      eventId: 9,
      at: T1,
    });
  });

  it('falls back to unknown_error when a failure arrives without a reason', () => {
    const withoutError = applyTransition(makeItem({ state: 'importing' }), 'failed', context());
    expect(withoutError.lastError).toBe(UNKNOWN_ERROR);
    expect(UNKNOWN_ERROR).toBe('unknown_error');

    const explicitNull = applyTransition(makeItem({ state: 'importing' }), 'failed', {
      ...context(),
      error: null,
    });
    expect(explicitNull.lastError).toBe(UNKNOWN_ERROR);
  });

  it('increments attempts only on failed -> queued', () => {
    const failed = applyTransition(makeItem({ state: 'downloading' }), 'failed', {
      ...context(),
      error: 'timeout',
    });
    expect(failed.attempts).toBe(0);

    const retried = applyTransition(failed, 'queued', context());
    expect(retried.attempts).toBe(1);
    expect(retried.lastError).toBeNull();

    // Second failure and second retry: the counter means "retries", not "moves".
    const failedAgain = applyTransition(retried, 'failed', { ...context(), error: 'timeout' });
    expect(failedAgain.attempts).toBe(1);
    const retriedAgain = applyTransition(failedAgain, 'queued', context());
    expect(retriedAgain.attempts).toBe(2);
    expect(retriedAgain.transitions).toHaveLength(4);
    expect(retriedAgain.transitions.at(-1)).toMatchObject({ from: 'failed', to: 'queued' });
  });

  it('accepts every legal edge of the table', () => {
    for (const from of QUEUE_STATES) {
      for (const to of QUEUE_STATES) {
        if (!canTransition(from, to)) {
          continue;
        }
        const next = applyTransition(makeItem({ state: from }), to, context());
        expect(next.state).toBe(to);
        expect(next.transitions).toHaveLength(1);
      }
    }
  });

  it('rejects every illegal pair with a typed error carrying from/to', () => {
    for (const from of QUEUE_STATES) {
      for (const to of QUEUE_STATES) {
        if (canTransition(from, to)) {
          continue;
        }
        expect(() => applyTransition(makeItem({ state: from }), to, context())).toThrow(
          InvalidTransitionError,
        );
      }
    }
  });

  it('names the rejected edge in the error message and properties', () => {
    try {
      applyTransition(makeItem({ state: 'imported' }), 'downloading', context());
      expect.unreachable('imported must not leave the terminal state');
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidTransitionError);
      expect(error).toBeInstanceOf(DomainError);

      const transitionError = error as InvalidTransitionError;
      expect(transitionError.from).toBe('imported');
      expect(transitionError.to).toBe('downloading');
      expect(transitionError.name).toBe('InvalidTransitionError');
      expect(transitionError.message).toBe('invalid queue transition: imported -> downloading');
    }
  });
});

describe('cancelQueueItem', () => {
  it('cancels an in-flight item as cancelled with the pinned reason', () => {
    for (const state of ['queued', 'published', 'downloading'] as const) {
      const next = cancelQueueItem(makeItem({ state }), T1);

      expect(next.state).toBe('cancelled');
      expect(next.lastError).toBe(CANCELLED_BY_USER);
      expect(next.lastError).toBe('cancelled_by_user');
      expect(next.attempts).toBe(0);
      expect(next.updatedAt).toBe(T1);
      expect(next.transitions.at(-1)).toEqual({
        from: state,
        to: 'cancelled',
        eventId: null,
        at: T1,
      });
    }
  });

  it('records the hub event id when one is supplied', () => {
    const next = cancelQueueItem(makeItem({ state: 'downloading' }), T1, 42);
    expect(next.transitions.at(-1)?.eventId).toBe(42);
  });

  it('refuses to cancel a terminal item', () => {
    for (const state of ['imported', 'failed', 'cancelled', 'swapped'] as const) {
      expect(() => cancelQueueItem(makeItem({ state }), T1)).toThrow(InvalidTransitionError);
    }
  });
});
