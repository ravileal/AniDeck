import { describe, expect, it } from 'vitest';
import { seriesHeaderFacts } from './headerFacts';
import { relationFixture, seriesFixture } from '../../../test/seriesFixtures';

/**
 * What the hero card says about a series (T26.3, T41).
 *
 * The rules live here instead of in the JSX: a film is `Filme`, a description falls back to the
 * original before it prints nothing, an unknown status has no badge, and the season line carries
 * the scheduled episode only when the api named one.
 */

describe('seriesHeaderFacts', () => {
  it('prints a film as Filme and a series as its season', () => {
    expect(seriesHeaderFacts(seriesFixture()).seasonLine).toBe('Temporada 1');
    expect(seriesHeaderFacts(seriesFixture({ format: 'MOVIE', season: 2 })).seasonLine).toBe(
      'Filme',
    );
  });

  it('appends the next episode to the season line only when there is one', () => {
    const releasing = seriesFixture({
      airingStatus: 'RELEASING',
      nextEpisodeNumber: 8,
      nextEpisodeAt: '2026-11-12T21:00:00.000Z',
    });
    expect(seriesHeaderFacts(releasing).seasonLine).toBe(
      'Temporada 1 · Próximo: E08 em 12/11 21:00',
    );
    expect(seriesHeaderFacts(seriesFixture()).seasonLine).toBe('Temporada 1');
  });

  it('carries the airing badge and the closed flag', () => {
    const finished = seriesHeaderFacts(seriesFixture({ airingStatus: 'FINISHED' }));
    expect(finished.airingLabel).toBe('Finalizado');
    expect(finished.airingTone).toBe('neutral');
    expect(finished.finished).toBe(true);

    const unknown = seriesHeaderFacts(seriesFixture());
    expect(unknown.airingLabel).toBeNull();
    expect(unknown.finished).toBe(false);
  });

  it('prefers the PT-BR synopsis and falls back to the original', () => {
    expect(
      seriesHeaderFacts(seriesFixture({ description: 'Original', descriptionPt: 'Traduzido' }))
        .synopsis,
    ).toBe('Traduzido');
    expect(
      seriesHeaderFacts(seriesFixture({ description: 'Original', descriptionPt: '   ' })).synopsis,
    ).toBe('Original');
    expect(seriesHeaderFacts(seriesFixture({ description: null })).synopsis).toBe('');
  });

  it('drops blank synonyms and orders the relations', () => {
    const facts = seriesHeaderFacts(
      seriesFixture({
        synonyms: ['Bloom Into You', '  ', 'Yagate'],
        relations: [
          relationFixture({ anilistId: 1, relationType: 'PREQUEL' }),
          relationFixture({ anilistId: 2 }),
        ],
      }),
    );
    expect(facts.synonyms).toEqual(['Bloom Into You', 'Yagate']);
    expect(facts.relations.map((relation) => relation.anilistId)).toEqual([2, 1]);
  });

  it('spells the meta line and the cover initials', () => {
    const facts = seriesHeaderFacts(seriesFixture());
    expect(facts.metaLabel).toBe('TV · 2018 · 13 episódios');
    expect(facts.initials).toBe('YK');
  });
});
