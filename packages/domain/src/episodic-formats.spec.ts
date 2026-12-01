import { describe, expect, it } from 'vitest';
import { EPISODIC_FORMATS, isEpisodicFormat } from './episodic-formats.js';

describe('isEpisodicFormat', () => {
  it('accepts every episode-carrying format AniList uses', () => {
    for (const format of ['TV', 'TV_SHORT', 'ONA', 'OVA', 'SPECIAL']) {
      expect(isEpisodicFormat(format)).toBe(true);
    }
    expect([...EPISODIC_FORMATS].sort()).toEqual(['ONA', 'OVA', 'SPECIAL', 'TV', 'TV_SHORT']);
  });

  it('rejects the formats that are one release, not a season', () => {
    expect(isEpisodicFormat('MOVIE')).toBe(false);
    expect(isEpisodicFormat('MUSIC')).toBe(false);
    expect(isEpisodicFormat('UNKNOWN')).toBe(false);
  });

  it('tolerates the spelling a column or a form hands in', () => {
    expect(isEpisodicFormat(' tv ')).toBe(true);
    expect(isEpisodicFormat('tv_short')).toBe(true);
    expect(isEpisodicFormat('')).toBe(false);
  });

  it('answers false for a row written before the field existed', () => {
    expect(isEpisodicFormat(null)).toBe(false);
    expect(isEpisodicFormat(undefined)).toBe(false);
  });
});
