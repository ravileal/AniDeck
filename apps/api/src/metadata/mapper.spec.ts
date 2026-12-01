import { describe, expect, it } from 'vitest';
import {
  collectNames,
  collectStudios,
  mapAnimeMetadata,
  mapRelations,
  MAX_DESCRIPTION_CHARS,
  plainText,
} from './mapper.js';
import type { AniListMediaNode } from './types.js';

/**
 * The AniList appearance fields the TV series page reads: `genres`, `studios` and `averageScore`.
 *
 * Three shapes matter and each one is asserted here on its own: a node that carries all three (the
 * live answer), a node that carries none (every recorded fixture, and any payload from an api older
 * than the selection set), and a node whose values are junk — because AniList nulls optional leaves
 * and the screen must not paint `undefined` as a genre.
 */

const node = (overrides: Partial<AniListMediaNode> = {}): AniListMediaNode => ({
  id: 101573,
  title: { romaji: 'Yagate Kimi ni Naru', english: 'Bloom Into You' },
  ...overrides,
});

describe('mapAnimeMetadata — genres, studios and averageScore', () => {
  it('maps all three from a node that carries them', () => {
    const media = mapAnimeMetadata(
      node({
        genres: ['Drama', 'Romance', 'Slice of Life'],
        studios: {
          edges: [
            { isMain: true, node: { name: 'Troyca' } },
            { isMain: false, node: { name: 'Studio Khara' } },
          ],
        },
        averageScore: 79,
      }),
    );

    expect(media.genres).toEqual(['Drama', 'Romance', 'Slice of Life']);
    // The main studio is the one the metadata line prints, so it comes first.
    expect(media.studios).toEqual(['Troyca', 'Studio Khara']);
    expect(media.averageScore).toBe(79);
  });

  it('answers empty arrays and a null score when the payload omits them', () => {
    const media = mapAnimeMetadata(node({ genres: null, studios: null, averageScore: null }));

    expect(media.genres).toEqual([]);
    expect(media.studios).toEqual([]);
    // `null` is "unrated", never `0`: the badge is not painted at all.
    expect(media.averageScore).toBeNull();
  });

  it('answers the same empty values for a node that never heard of the fields', () => {
    const media = mapAnimeMetadata(node());

    expect(media.genres).toEqual([]);
    expect(media.studios).toEqual([]);
    expect(media.averageScore).toBeNull();
  });

  it('keeps a real zero score: 0 is a rating, not a missing value', () => {
    expect(mapAnimeMetadata(node({ averageScore: 0 })).averageScore).toBe(0);
    expect(mapAnimeMetadata(node({ averageScore: Number.NaN })).averageScore).toBeNull();
  });

  it('drops blanks, duplicates and nameless studios', () => {
    const media = mapAnimeMetadata(
      node({
        genres: ['Drama', '  ', 'Drama', 'Romance'],
        studios: {
          edges: [
            { isMain: true, node: { name: '  ' } },
            { isMain: false, node: { name: 'Troyca' } },
            null,
            { isMain: true, node: null },
            { isMain: true, node: { name: 'Troyca' } },
          ],
        },
      }),
    );

    expect(media.genres).toEqual(['Drama', 'Romance']);
    // Deduped before the main/other split, so the one real studio is not listed twice.
    expect(media.studios).toEqual(['Troyca']);
  });

  it('puts every main studio before the rest, keeping AniList order inside each group', () => {
    const studios = collectStudios({
      edges: [
        { isMain: false, node: { name: 'Madhouse' } },
        { isMain: true, node: { name: 'MAPPA' } },
        { isMain: false, node: { name: 'Dr Movie' } },
        { isMain: true, node: { name: 'Studio Bind' } },
      ],
    });

    expect(studios).toEqual(['MAPPA', 'Studio Bind', 'Madhouse', 'Dr Movie']);
  });

  it('keeps AniList order when no studio is flagged as main', () => {
    const studios = collectStudios({
      edges: [{ node: { name: 'A' } }, { isMain: null, node: { name: 'B' } }],
    });

    expect(studios).toEqual(['A', 'B']);
  });

  it('accepts a non-array genres field without throwing', () => {
    expect(collectNames('Drama')).toEqual([]);
    expect(collectStudios({ edges: 'Troyca' })).toEqual([]);
    expect(collectStudios({ nodes: [{ name: 'Troyca' }] })).toEqual([]);
    expect(collectStudios(null)).toEqual([]);
  });
});

describe('plainText — the AniList synopsis as the screen prints it', () => {
  it('strips tags, decodes entities and collapses whitespace', () => {
    expect(
      plainText('A boy meets <i>a girl</i>.<br><br>They fall in love &amp; everything changes.'),
    ).toBe('A boy meets a girl. They fall in love & everything changes.');
  });

  it('keeps a string that has no markup at all', () => {
    expect(plainText('  Yagate Kimi ni Naru.  ')).toBe('Yagate Kimi ni Naru.');
  });

  it('answers null for the shapes AniList uses for "no synopsis"', () => {
    expect(plainText(null)).toBeNull();
    expect(plainText(undefined)).toBeNull();
    expect(plainText('')).toBeNull();
    expect(plainText('   ')).toBeNull();
    expect(plainText('<br>')).toBeNull();
    expect(plainText(42)).toBeNull();
  });

  it('caps a runaway synopsis instead of storing it whole', () => {
    const long = plainText('x'.repeat(MAX_DESCRIPTION_CHARS + 100));
    expect(long).not.toBeNull();
    expect(long?.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS + 1);
    expect(long?.endsWith('…')).toBe(true);
  });

  it('is what mapAnimeMetadata stores for the description field', () => {
    expect(mapAnimeMetadata(node({ description: 'Line one.<br>Line two.' })).description).toBe(
      'Line one. Line two.',
    );
    expect(mapAnimeMetadata(node({ description: null })).description).toBeNull();
  });
});

describe('the title chain — romaji, else english, else native, else the id', () => {
  it.each([
    {
      title: { romaji: 'Yagate Kimi ni Naru', english: 'Bloom Into You' },
      expected: 'Yagate Kimi ni Naru',
    },
    {
      title: { romaji: '  ', english: 'Bloom Into You', native: 'やがて' },
      expected: 'Bloom Into You',
    },
    { title: { romaji: null, english: '', native: 'やがて' }, expected: 'やがて' },
  ])('walks the chain down to $expected', (row) => {
    expect(mapAnimeMetadata(node({ title: row.title })).titleRomaji).toBe(row.expected);
  });

  it('answers `AniList <id>` when the payload carries no title at all', () => {
    expect(mapAnimeMetadata(node({ id: 101_573, title: {} })).titleRomaji).toBe('AniList 101573');
    expect(mapAnimeMetadata(node({ id: 7, title: null })).titleRomaji).toBe('AniList 7');
  });
});

describe('mapRelations — the field table and the edges it drops', () => {
  const edge = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    relationType: 'SEQUEL',
    node: {
      id: 2,
      idMal: 3,
      title: { romaji: 'Bloom Into You', english: 'Bloom Into You' },
      format: 'TV',
      seasonYear: 2027,
      status: 'RELEASING',
      coverImage: { large: 'https://img/2.jpg' },
    },
    ...overrides,
  });

  it('reads every leaf of the relation from its edge and node', () => {
    expect(mapRelations({ edges: [edge()] })).toEqual([
      {
        relationType: 'SEQUEL',
        anilistId: 2,
        malId: 3,
        titleRomaji: 'Bloom Into You',
        titleEnglish: 'Bloom Into You',
        format: 'TV',
        year: 2027,
        status: 'RELEASING',
        coverImage: 'https://img/2.jpg',
      },
    ]);
  });

  it('falls back to the english title when romaji is blank', () => {
    const [relation] = mapRelations({
      edges: [edge({ node: { id: 2, title: { romaji: '   ', english: 'English Only' } } })],
    });
    expect(relation?.titleRomaji).toBe('English Only');
    expect(relation?.titleEnglish).toBe('English Only');
  });

  it.each([
    { label: 'a missing relation type', overrides: { relationType: null } },
    { label: 'a missing node id', overrides: { node: { id: null, title: { romaji: 'X' } } } },
    { label: 'a missing title', overrides: { node: { id: 2, title: {} } } },
  ])('drops an edge with $label (the required rows)', (row) => {
    expect(mapRelations({ edges: [edge(row.overrides)] })).toEqual([]);
  });

  it('keeps the first of two edges with the same type and id', () => {
    const relations = mapRelations({
      edges: [edge(), edge({ node: { id: 2, title: { romaji: 'Duplicated' } } })],
    });
    expect(relations).toHaveLength(1);
    expect(relations[0]?.titleRomaji).toBe('Bloom Into You');
  });
});
