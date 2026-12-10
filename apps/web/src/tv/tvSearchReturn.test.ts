import { describe, expect, it } from 'vitest';
import {
  claimTvSearchRequest,
  requestTvSearch,
  returnStateOf,
  searchReturnOf,
  tvSearchTermOf,
} from './tvSearchReturn';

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

/**
 * Run anime-tracker-ui-v3: «Buscar» existe na barra de toda rota, mas as respostas só têm parede em
 * `/tv`. A rota sem parede pede o campo e navega; a barra que monta em `/tv` responde uma vez.
 */
describe('requestTvSearch / claimTvSearchRequest', () => {
  it('hands the request to exactly one claim', () => {
    // ANTES: nada pendente.
    expect(claimTvSearchRequest()).toBe(false);

    // DURANTE: a rota sem parede pede o campo.
    requestTvSearch();

    // DEPOIS: a primeira barra responde; uma segunda montagem não reabre uma busca que ninguém pediu.
    expect(claimTvSearchRequest()).toBe(true);
    expect(claimTvSearchRequest()).toBe(false);
  });

  it('a second request is a new request, not a duplicate answer', () => {
    requestTvSearch();
    expect(claimTvSearchRequest()).toBe(true);

    requestTvSearch();
    expect(claimTvSearchRequest()).toBe(true);
    expect(claimTvSearchRequest()).toBe(false);
  });
});
