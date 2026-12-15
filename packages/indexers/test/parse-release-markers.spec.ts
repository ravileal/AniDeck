import { describe, expect, it } from 'vitest';

import {
  detectSeason,
  detectVersion,
  hasBatchMarker,
  isBatchRelease,
  isSeasonPack,
} from '../src/parse/release-markers.js';

/** Unit coverage for the markers that are not the episode number: season, version, pack, batch. */

describe('detectSeason', () => {
  it.each([
    ['[G] Show S02E05', 2],
    ['[G] Show S03 [1080p]', 3],
    ['[G] Show Season 4', 4],
    ['[G] Show 2nd Season', 2],
    ['[G] Show - 05', null],
    ['[G] Movie', null],
  ])('%s → %s', (title, season) => {
    expect(detectSeason(title)).toBe(season);
  });
});

describe('detectVersion', () => {
  it.each([
    ['[G] Show - 05v3', 3],
    ['[G] Show v2', 2],
    ['[G] Show Version 3', 3],
    ['[G] Show - 05', 1],
  ])('%s → %s', (title, version) => {
    expect(detectVersion(title)).toBe(version);
  });
});

describe('isSeasonPack', () => {
  it('treats a run from episode 1 as a pack', () => {
    expect(isSeasonPack([1, 2, 3], '[G] Show')).toBe(true);
  });

  it('treats a single numbered episode as a single file', () => {
    expect(isSeasonPack([5], '[G] Show S01')).toBe(false);
  });

  it('treats an unnumbered cour segment as non-pack, not as a whole season (SC-D2)', () => {
    expect(isSeasonPack([], '[G] Show (The Final Season) - Part 1')).toBe(false);
    expect(isSeasonPack([], '[G] Show Season 2 Part 1')).toBe(false);
    expect(isSeasonPack([], '[G] Show (The Final Season)')).toBe(false);
    // A numbered final season still names the whole season it carries.
    expect(isSeasonPack([], '[G] Show Final Season 4')).toBe(true);
    expect(isSeasonPack([], '[G] Show S01 [1080p]')).toBe(true);
  });

  it('treats a year-bearing unnumbered film title as non-pack (SC-D5)', () => {
    expect(
      isSeasonPack(
        [],
        '[Trix] Spirited Away (2001) [Dual Audio] [Multi Subs] (BD 1080p AV1) - Sen to Chihiro no Kamikakushi',
      ),
    ).toBe(false);
    expect(isSeasonPack([], '[G] Show (2026) [1080p]')).toBe(false);
    // A named season or batch claim still makes the unnumbered release a pack.
    expect(isSeasonPack([], '[G] Show (2024) Season 1 [1080p]')).toBe(true);
    expect(isSeasonPack([], '[G] Show (2024) Complete [1080p]')).toBe(true);
    // Without a year the title alone cannot tell a film from the T9.8 bare pack: unchanged.
    expect(isSeasonPack([], '[G] Show [1080p]')).toBe(true);
  });

  it('treats an unnumbered title as a pack unless it names a film or special', () => {
    expect(isSeasonPack([], '[G] Show S01 [1080p]')).toBe(true);
    expect(isSeasonPack([], '[G] Show Movie')).toBe(false);
    expect(isSeasonPack([], '[G] Show OVA')).toBe(false);
  });
});

describe('batch markers', () => {
  it('reads the batch word and the multi-episode list', () => {
    expect(hasBatchMarker('[G] Show Complete')).toBe(true);
    expect(hasBatchMarker('[G] Show - 01')).toBe(false);
    expect(isBatchRelease('[G] Show', [1, 2])).toBe(true);
    expect(isBatchRelease('[G] Show', [1])).toBe(false);
  });
});
