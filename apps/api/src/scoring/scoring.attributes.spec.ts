import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '@ravileal/anime-tracker-indexers';
import { describe, expect, it } from 'vitest';
import type { Release } from '../db/types.js';
import type { ScoringAttributeGroup } from '../series/series.scoring.dto.js';
import { buildAttributes } from './scoring.attributes.js';

const NOW = '2026-11-05T12:00:00.000Z';
const GIB = 1024 ** 3;

/** A stored row; the attribute table only reads `parsed`, `seeders`, `category` and `size`. */
const release = (overrides: Partial<Release>): Release => ({
  id: 1,
  seriesId: 1,
  indexer: 'nyaa',
  title: 'title',
  guid: 'guid',
  infoHash: null,
  size: 0,
  seeders: null,
  category: null,
  parsed: {},
  score: 0,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: NOW,
  ...overrides,
});

const group = (groups: ScoringAttributeGroup[], key: string): ScoringAttributeGroup =>
  groups.find((candidate) => candidate.key === key) as ScoringAttributeGroup;

const countOf = (groups: ScoringAttributeGroup[], key: string, value: string): number =>
  group(groups, key).values.find((entry) => entry.value === value)?.count ?? -1;

describe('buildAttributes', () => {
  const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { maxSizeGb: 1 });
  const groups = buildAttributes(profile, [
    release({
      parsed: { attributes: { subs: 'ptbr' }, group: 'SubsPlease', trusted: true },
      seeders: 10,
      category: 'Anime (Non-English)',
      size: 0.5 * GIB,
    }),
    // Legacy row: no `attributes` map, only the pre-T12.1 alias field.
    release({ id: 2, parsed: { subs: 'eng' }, seeders: null, category: 'Anime', size: 2 * GIB }),
  ]);

  it('counts a criterion from the attributes map and from the legacy alias field', () => {
    expect(countOf(groups, 'subs', 'ptbr')).toBe(1);
    expect(countOf(groups, 'subs', 'eng')).toBe(1);
  });

  it('counts a null seeder count as unknown instead of inventing it into the 0 band', () => {
    expect(countOf(groups, 'seeders', '10')).toBe(1);
    expect(countOf(groups, 'seeders', '0')).toBe(0);
  });

  it('classifies trusted, category and size the same way the screen reads them', () => {
    expect(countOf(groups, 'trusted', 'true')).toBe(1);
    expect(countOf(groups, 'trusted', 'false')).toBe(1);
    expect(countOf(groups, 'category', 'non_english')).toBe(1);
    expect(countOf(groups, 'category', 'none')).toBe(1);
    expect(countOf(groups, 'size', 'within')).toBe(1);
    expect(countOf(groups, 'size', 'over')).toBe(1);
    expect(countOf(groups, 'group', 'SubsPlease')).toBe(1);
  });

  it('keeps the profile set order, then the fixed groups', () => {
    expect(groups.map((entry) => entry.key)).toEqual([
      'subs',
      'resolution',
      'codec',
      'source',
      'seeders',
      'trusted',
      'category',
      'size',
      'group',
    ]);
  });
});
