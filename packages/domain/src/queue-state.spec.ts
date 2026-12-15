import { describe, expect, it } from 'vitest';
import { DomainError, InvalidQueueStateError } from './errors.js';
import {
  canTransition,
  isQueueState,
  isTerminal,
  nextStates,
  QUEUE_STATES,
  RETRY_STATE,
  TRANSITIONS,
  validateQueueState,
  type QueueState,
} from './queue-state.js';

/**
 * The edges are restated here on purpose: deleting or adding an edge must break this test, and the
 * matrix below is the plan §4 table verbatim plus the cancel rail (`imported`/`cancelled -> ∅`,
 * `failed -> queued` retry only).
 */
const LEGAL_EDGES: Record<QueueState, QueueState[]> = {
  queued: ['published', 'failed', 'cancelled'],
  published: ['downloading', 'failed', 'cancelled', 'swapped'],
  downloading: ['importing', 'failed', 'cancelled', 'swapped'],
  importing: ['imported', 'failed', 'downloading'],
  imported: [],
  failed: ['queued'],
  cancelled: [],
  swapped: [],
};

const edge = (from: QueueState, to: QueueState): string => `${from}->${to}`;

describe('queue state table', () => {
  it('declares the eight contract states in pipeline order', () => {
    expect(QUEUE_STATES).toEqual([
      'queued',
      'published',
      'downloading',
      'importing',
      'imported',
      'failed',
      'cancelled',
      'swapped',
    ]);
  });

  it('exposes the same edges as the documented matrix', () => {
    const fromTable = QUEUE_STATES.flatMap((from) =>
      TRANSITIONS[from].map((to) => edge(from, to)),
    ).sort();
    const fromMatrix = QUEUE_STATES.flatMap((from) =>
      LEGAL_EDGES[from].map((to) => edge(from, to)),
    ).sort();

    expect(fromTable).toEqual(fromMatrix);
    expect(fromTable).toHaveLength(15);
  });

  it('accepts every legal edge and rejects every other pair', () => {
    const accepted: string[] = [];
    const rejected: string[] = [];

    for (const from of QUEUE_STATES) {
      for (const to of QUEUE_STATES) {
        (canTransition(from, to) ? accepted : rejected).push(edge(from, to));
      }
    }

    expect(accepted.sort()).toEqual(
      QUEUE_STATES.flatMap((from) => LEGAL_EDGES[from].map((to) => edge(from, to))).sort(),
    );
    // 8 states -> 64 ordered pairs, 15 legal, 49 rejected.
    expect(accepted).toHaveLength(15);
    expect(rejected).toHaveLength(49);
  });

  it('never lets imported, cancelled or swapped leave and only lets failed retry', () => {
    expect(nextStates('imported')).toEqual([]);
    expect(nextStates('cancelled')).toEqual([]);
    expect(nextStates('swapped')).toEqual([]);
    expect(nextStates('failed')).toEqual(['queued']);
    expect(nextStates('queued')).toEqual(['published', 'failed', 'cancelled']);
  });

  it('pins the retry target to queued', () => {
    expect(RETRY_STATE).toBe('queued');
  });
});

describe('isTerminal', () => {
  it('treats imported, failed, cancelled and swapped as terminal', () => {
    expect(isTerminal('imported')).toBe(true);
    expect(isTerminal('failed')).toBe(true);
    expect(isTerminal('cancelled')).toBe(true);
    expect(isTerminal('swapped')).toBe(true);
  });

  it('treats every in-flight state as non-terminal', () => {
    expect(isTerminal('queued')).toBe(false);
    expect(isTerminal('published')).toBe(false);
    expect(isTerminal('downloading')).toBe(false);
    expect(isTerminal('importing')).toBe(false);
  });

  it('agrees with the table for all eight states', () => {
    for (const state of QUEUE_STATES) {
      const expected =
        state === 'imported' || state === 'failed' || state === 'cancelled' || state === 'swapped';
      expect(isTerminal(state)).toBe(expected);
    }
  });
});

describe('isQueueState', () => {
  it('accepts every state from the table', () => {
    for (const state of QUEUE_STATES) {
      expect(isQueueState(state)).toBe(true);
    }
  });

  it('rejects non-strings, unknown words and case variants', () => {
    expect(isQueueState(42)).toBe(false);
    expect(isQueueState(null)).toBe(false);
    expect(isQueueState(undefined)).toBe(false);
    expect(isQueueState('')).toBe(false);
    expect(isQueueState('Queued')).toBe(false);
    expect(isQueueState('done')).toBe(false);
  });
});

describe('validateQueueState', () => {
  it('returns the narrowed value for a known state', () => {
    const value = validateQueueState('downloading');
    expect(value).toBe('downloading');
    // The narrowing is real: this assignment only type-checks for QueueState.
    const state: QueueState = value;
    expect(isTerminal(state)).toBe(false);
  });

  it('throws InvalidQueueStateError carrying the offending value', () => {
    expect(() => validateQueueState('canceled')).toThrow(InvalidQueueStateError);
    expect(() => validateQueueState('canceled')).toThrow(/unknown queue state: canceled/);

    try {
      validateQueueState('canceled');
      expect.unreachable('validateQueueState must throw for an unknown state');
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidQueueStateError);
      expect(error).toBeInstanceOf(DomainError);
      expect(error).toBeInstanceOf(Error);

      const stateError = error as InvalidQueueStateError;
      expect(stateError.value).toBe('canceled');
      expect(stateError.name).toBe('InvalidQueueStateError');
    }
  });
});
