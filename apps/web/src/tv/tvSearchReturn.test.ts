import { describe, expect, it } from 'vitest';
import { returnStateOf, searchReturnOf, tvSearchTermOf } from './tvSearchReturn';

/**
 * The one thing a preview owes the shelf: when it was opened from a search result, Voltar has to
 * reopen that search — the term travels in the history state, never in the address bar (where it
 * would also change what «Biblioteca» promises).
 */

describe('searchReturnOf', () => {
  it('carries the term of a search result', () => {
    expect(searchReturnOf('result', 'tokyo')).toEqual({ tvSearchTerm: 'tokyo' });
  });

  it('carries nothing for a library card, an empty term or a blank one', () => {
    expect(searchReturnOf('series', 'tokyo')).toBeNull();
    expect(searchReturnOf('result', '')).toBeNull();
    expect(searchReturnOf('result', '   ')).toBeNull();
  });
});

describe('tvSearchTermOf / returnStateOf', () => {
  it('reads the term back, and answers the empty shelf for every other history entry', () => {
    expect(tvSearchTermOf({ tvSearchTerm: 'tokyo' })).toBe('tokyo');
    expect(tvSearchTermOf(null)).toBe('');
    expect(tvSearchTermOf(undefined)).toBe('');
    expect(tvSearchTermOf('tokyo')).toBe('');
    expect(tvSearchTermOf({ tvSearchTerm: 7 })).toBe('');
  });

  it('normalises the state it hands back to /tv', () => {
    expect(returnStateOf({ tvSearchTerm: 'tokyo' })).toEqual({ tvSearchTerm: 'tokyo' });
    expect(returnStateOf({ other: true })).toBeNull();
    expect(returnStateOf(null)).toBeNull();
  });
});
