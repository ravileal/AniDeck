import { describe, expect, it } from 'vitest';
import {
  GRAB_ACTIVE_STATES,
  isGrabActiveState,
  isLiveDownloadState,
  normaliseInfoHashOrNull,
} from '@ravileal/anime-tracker-domain';
import { ACTIVE_QUEUE_STATES, queuePhaseOf } from '../db/types.js';
import * as watchService from '../watch/watch.service.js';

/**
 * The api half of the consolidation. The grab keeps its own idempotency (an `importing` row is
 * re-grabbed when the file is gone), while playback treats the same state as still on its way.
 * One helper normalises the hash for the two playback routes and the thumbnail enricher.
 */
describe('api state vocabulary', () => {
  it('reads grab idempotency from the canonical list, not from a second copy', () => {
    expect(ACTIVE_QUEUE_STATES).toEqual(GRAB_ACTIVE_STATES);
    expect(isGrabActiveState('importing')).toBe(false);
    expect(isLiveDownloadState('importing')).toBe(true);
  });

  it('derives one phase from the DTO state, with importing unaffected by preparation', () => {
    expect(queuePhaseOf('importing', 'preparing')).toBe('importing');
    expect(queuePhaseOf('imported', null)).toBe('imported');
    expect(queuePhaseOf('queued', 'ready')).toBe('downloading');
  });

  it('does not export the unused phaseOfState any more', () => {
    expect('phaseOfState' in watchService).toBe(false);
  });
});

describe('api hash normalisation', () => {
  it('is one helper for uppercase, padded and empty hashes', () => {
    expect(normaliseInfoHashOrNull('  ABCDEF0123 ')).toBe('abcdef0123');
    expect(normaliseInfoHashOrNull('   ')).toBeNull();
  });
});
