import { describe, expect, it } from 'vitest';

import { parseMediaResponse } from '../../src/metadata/index.js';
import { fixtureJson } from './helpers.js';

/**
 * `Media.relations` mapping (task T9.3). The recorded captures predate the field, so the happy
 * path uses the derived `media-relations.json`; the edge-shaped corner cases are inline payloads.
 */

const mediaOf = (payload: unknown) => {
  const entry = parseMediaResponse(payload);
  if (entry === null) throw new Error('payload must contain a media node');
  return entry;
};

describe('AniList relations', () => {
  it('maps the derived fixture edges in AniList order', () => {
    const entry = parseMediaResponse(fixtureJson('media-relations.json'));

    expect(entry?.relations).toEqual([
      {
        relationType: 'SEQUEL',
        anilistId: 101574,
        malId: null,
        titleRomaji: 'Yagate Kimi ni Naru: Saeki Sayaka ni Tsuite',
        titleEnglish: null,
        format: 'MOVIE',
        year: 2024,
        status: 'FINISHED',
        coverImage: null,
      },
      {
        relationType: 'PREQUEL',
        anilistId: 101572,
        malId: 39838,
        titleRomaji: 'Yagate Kimi ni Naru: Prologue',
        titleEnglish: 'Bloom Into You: Prologue',
        format: 'OVA',
        year: 2018,
        status: 'FINISHED',
        coverImage:
          'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/nx101572-example.jpg',
      },
    ]);
  });

  it('yields [] for a payload recorded before the field existed', () => {
    expect(parseMediaResponse(fixtureJson('media-101573.json'))?.relations).toEqual([]);
    expect(
      mediaOf({ data: { Media: { id: 1, title: { romaji: 'No Relations' } } } }).relations,
    ).toEqual([]);
  });

  it('skips unusable edges and dedupes by relationType + anilistId', () => {
    const entry = mediaOf({
      data: {
        Media: {
          id: 10,
          title: { romaji: 'Main' },
          relations: {
            edges: [
              null,
              { relationType: 'SEQUEL', node: null },
              { relationType: 'SEQUEL', node: { id: null, title: { romaji: 'No Id' } } },
              { relationType: 'SEQUEL', node: { id: 11, title: null } },
              { relationType: 'SEQUEL', node: { id: 11, title: { romaji: '  ' } } },
              { relationType: null, node: { id: 11, title: { romaji: 'No Type' } } },
              { relationType: 'SEQUEL', node: { id: 11, title: { romaji: 'First Sequel' } } },
              { relationType: 'SEQUEL', node: { id: 11, title: { romaji: 'Duplicate Sequel' } } },
              { relationType: 'PREQUEL', node: { id: 11, title: { romaji: 'Same Node' } } },
              {
                relationType: 'SIDE_STORY',
                node: { id: 12, title: { romaji: null, english: 'English Only' } },
              },
            ],
          },
        },
      },
    });

    expect(entry.relations).toEqual([
      {
        relationType: 'SEQUEL',
        anilistId: 11,
        malId: null,
        titleRomaji: 'First Sequel',
        titleEnglish: null,
        format: null,
        year: null,
        status: null,
        coverImage: null,
      },
      {
        relationType: 'PREQUEL',
        anilistId: 11,
        malId: null,
        titleRomaji: 'Same Node',
        titleEnglish: null,
        format: null,
        year: null,
        status: null,
        coverImage: null,
      },
      {
        relationType: 'SIDE_STORY',
        anilistId: 12,
        malId: null,
        titleRomaji: 'English Only',
        titleEnglish: 'English Only',
        format: null,
        year: null,
        status: null,
        coverImage: null,
      },
    ]);
  });

  it('treats a non-object relations field as empty', () => {
    expect(
      mediaOf({ data: { Media: { id: 1, title: { romaji: 'X' }, relations: 'nope' } } }).relations,
    ).toEqual([]);
    expect(
      mediaOf({ data: { Media: { id: 1, title: { romaji: 'X' }, relations: { edges: {} } } } })
        .relations,
    ).toEqual([]);
  });
});
