import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildTargetPath,
  episodeTitle,
  normalizeExtension,
  pad2,
  sanitizeSegment,
  TITLE_MAX_LENGTH,
} from '../../src/importer/naming.js';

const target = (overrides: Partial<Parameters<typeof buildTargetPath>[0]> = {}) =>
  buildTargetPath({
    libraryRoot: '/animes',
    seriesTitleRomaji: 'Yagate Kimi ni Naru',
    season: 1,
    episodeNumber: 3,
    title: 'The One I Love',
    extension: 'mkv',
    ...overrides,
  });

describe('sanitizeSegment', () => {
  it('replaces every NTFS-forbidden character with a dash', () => {
    expect(sanitizeSegment('a/b\\c:d*e?f"g<h>i|j')).toBe('a-b-c-d-e-f-g-h-i-j');
  });

  it('collapses runs of whitespace and trims the ends', () => {
    expect(sanitizeSegment('  A   B\tC  ')).toBe('A B C');
  });
});

describe('pad2 and extensions', () => {
  it('pads to a two-digit minimum and keeps longer numbers', () => {
    expect(pad2(3)).toBe('03');
    expect(pad2(12)).toBe('12');
    expect(pad2(-1)).toBe('00');
    expect(pad2(Number.NaN)).toBe('00');
  });

  it('normalises extensions from dots and case', () => {
    expect(normalizeExtension('.MKV')).toBe('mkv');
    expect(normalizeExtension('mkv')).toBe('mkv');
    expect(normalizeExtension(undefined)).toBe('mkv');
    expect(normalizeExtension('not an extension')).toBe('mkv');
  });
});

describe('episodeTitle', () => {
  it('falls back to Episode {n} when the title is absent or blank', () => {
    expect(episodeTitle(null, 3)).toBe('Episode 3');
    expect(episodeTitle('   ', 7)).toBe('Episode 7');
  });

  it('sanitises and trims the title to the maximum length', () => {
    expect(episodeTitle('A/B', 1)).toBe('A-B');
    const long = 'x'.repeat(TITLE_MAX_LENGTH + 40);
    expect(episodeTitle(long, 1)).toHaveLength(TITLE_MAX_LENGTH);
  });
});

describe('buildTargetPath', () => {
  it('builds the flat prod layout with no Season folder', () => {
    expect(target()).toBe(
      path.join(
        '/animes',
        'Yagate Kimi ni Naru',
        'Yagate Kimi ni Naru - S01E03 - The One I Love.mkv',
      ),
    );
    expect(target()).not.toContain('Season 01');
  });

  it('sanitises the series title and the user-supplied title', () => {
    const result = target({
      seriesTitleRomaji: 'Kaguya-sama: Love is War?',
      title: 'I Will Make You Confess/Notice',
    });

    expect(result).toBe(
      path.join(
        '/animes',
        'Kaguya-sama- Love is War-',
        'Kaguya-sama- Love is War- - S01E03 - I Will Make You Confess-Notice.mkv',
      ),
    );
    expect(result).not.toMatch(/[:?]/);
  });

  it('uses the Episode {n} fallback for a missing title', () => {
    expect(target({ episodeNumber: 12, title: undefined })).toContain(
      'Yagate Kimi ni Naru - S01E12 - Episode 12.mkv',
    );
  });

  it('keeps a relative path when no root is supplied', () => {
    expect(target({ libraryRoot: '' })).toBe(
      path.join('Yagate Kimi ni Naru', 'Yagate Kimi ni Naru - S01E03 - The One I Love.mkv'),
    );
  });

  it('falls back to Unknown Series for a blank series title', () => {
    expect(target({ seriesTitleRomaji: '   ' })).toContain(
      path.join('Unknown Series', 'Unknown Series - S01E03 - The One I Love.mkv'),
    );
  });

  it('pads long seasons without truncating them', () => {
    expect(target({ season: 10, episodeNumber: 105 })).toContain('S10E105');
  });
});
