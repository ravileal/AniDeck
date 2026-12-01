import { describe, expect, it } from 'vitest';
import type { RawRelease } from '@ravileal/anime-tracker-indexers';
import {
  dedupeReleases,
  keepForEpisode,
  keepForSeriesTitle,
  searchAliases,
} from './releases.query.js';

/**
 * The pure read rules of the release pipeline: the alias list, the two gates and the feed dedupe.
 * They are the one answer the refresh, the read path, the previews and the coverage summary ask,
 * so each rule is asserted here without a repository or a search port.
 */

const series = {
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  synonyms: ['Yagate Kimi ni Naru', 'Bloom Into You', 'Yagate', 'Yagate 2', 'Yagate 3'],
  titleNative: 'やがて君になる',
};

const raw = (overrides: Partial<RawRelease> = {}): RawRelease => ({
  indexer: 'nyaa',
  title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p]',
  guid: 'https://nyaa.si/view/1',
  link: 'https://nyaa.si/view/1',
  torrentUrl: null,
  infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  size: 1_000,
  seeders: 10,
  leechers: 1,
  category: 'Anime',
  trusted: false,
  publishedAt: null,
  raw: {},
  ...overrides,
});

describe('searchAliases — romaji, english, native, then a near-variant synonym, capped at four', () => {
  it('keeps the four aliases the pipeline searches with, native title included', () => {
    const aliases = searchAliases(series);

    expect(aliases).toEqual(['Yagate Kimi ni Naru', 'Bloom Into You', 'やがて君になる', 'Yagate']);
  });
});

describe('keepForEpisode — one pool predicate for every caller', () => {
  it('keeps everything when the query names no episode', () => {
    expect(keepForEpisode({ episodes: [3] }, undefined)).toBe(true);
  });

  it('keeps a row that names the episode', () => {
    expect(keepForEpisode({ episodes: [3] }, 3)).toBe(true);
    expect(keepForEpisode({ episodes: [2, 3, 4] }, 3)).toBe(true);
  });

  it('keeps an unnumbered pack and an unnumbered batch for any episode', () => {
    expect(keepForEpisode({ episodes: [], isSeasonPack: true }, 7)).toBe(true);
    expect(keepForEpisode({ episodes: [], isBatch: true }, 7)).toBe(true);
  });

  it('does not keep a numbered row that names another episode', () => {
    expect(keepForEpisode({ episodes: [300] }, 1)).toBe(false);
    expect(keepForEpisode({ episodes: [] }, 1)).toBe(false);
  });
});

describe('keepForSeriesTitle — identity, not preference', () => {
  it('drops a row whose title names no alias of the series', () => {
    const rows = [
      { title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p]' },
      { title: '[SubsPlease] Another Show - 01 [1080p]' },
    ];

    expect(keepForSeriesTitle(rows, ['Yagate Kimi ni Naru'])).toEqual([rows[0]]);
  });
});

describe('dedupeReleases — infohash first, guid otherwise', () => {
  it('collapses a second row that carries the same infohash, keeping the first', () => {
    const nyaa = raw();
    const tokyotosho = raw({ indexer: 'tokyotosho', guid: 'https://tokyotosho.info/details/1' });

    expect(dedupeReleases([nyaa, tokyotosho])).toEqual([nyaa]);
  });

  it('keeps two rows with no infohash even when the guids differ', () => {
    const first = raw({ infoHash: null, guid: 'guid:1' });
    const second = raw({ infoHash: '', guid: 'guid:2' });

    expect(dedupeReleases([first, second])).toEqual([first, second]);
  });

  it('does not collapse a hashless row onto a hashed one', () => {
    const hashed = raw();
    const hashless = raw({ guid: 'guid:2', infoHash: null });

    expect(dedupeReleases([hashed, hashless])).toEqual([hashed, hashless]);
  });
});
