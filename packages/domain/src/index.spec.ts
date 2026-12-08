import { describe, expect, it } from 'vitest';
import * as domain from './index.js';

describe('domain package', () => {
  it('is wired under its workspace name', () => {
    expect(domain.DOMAIN_PACKAGE).toBe('@ravileal/anime-tracker-domain');
  });

  it('exports the whole shared vocabulary from the barrel', () => {
    // Runtime surface: the types are checked by every consumer's typechecker, the values here.
    expect(Object.keys(domain).sort()).toEqual([
      'CANCELLED_BY_USER',
      'DOMAIN_PACKAGE',
      'DomainError',
      'GRAB_ACTIVE_STATES',
      'IMPORT_ELIGIBLE_STATES',
      'InvalidQueueStateError',
      'InvalidTransitionError',
      'LIVE_DOWNLOAD_STATES',
      'QUEUE_STATES',
      'RETRY_STATE',
      'TRANSITIONS',
      'UNKNOWN_ERROR',
      'applyTransition',
      'canTransition',
      'cancelQueueItem',
      'episodeKey',
      'isGrabActiveState',
      'isLiveDownloadState',
      'isPlayableAnswer',
      'isQueueState',
      'isTerminal',
      'isWatchableNow',
      'nextStates',
      'normaliseInfoHash',
      'normaliseInfoHashOrNull',
      'shouldImport',
      'validateQueueState',
    ]);
  });

  it('keeps the queue state machine usable straight from the barrel', () => {
    expect(domain.canTransition('queued', 'published')).toBe(true);
    expect(domain.canTransition('published', 'imported')).toBe(false);
    expect(domain.isTerminal('imported')).toBe(true);
    expect(domain.episodeKey(1, 3)).toBe('S01E03');
  });

  it('exposes typed errors that stay distinguishable', () => {
    const invalidState = new domain.InvalidQueueStateError('nope');
    const invalidTransition = new domain.InvalidTransitionError('queued', 'importing');

    expect(invalidState).toBeInstanceOf(domain.DomainError);
    expect(invalidTransition).toBeInstanceOf(domain.DomainError);
    expect(invalidTransition.from).toBe('queued');
    expect(invalidTransition.to).toBe('importing');
  });
});
