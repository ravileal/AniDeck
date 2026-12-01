import { describe, expect, it } from 'vitest';

import type { ParsedRelease } from '../src/parse.js';
import {
  attributeMap,
  categoryLanguage,
  findMatch,
  findMissing,
  findPreferredGroup,
} from '../src/score/signals.js';

/** Unit coverage for the signal readers: the attribute map and the profile-array matches. */

describe('categoryLanguage', () => {
  it.each([
    ['Anime - English-translated', 'english'],
    ['Anime - Non-English-translated', 'non_english'],
    ['Anime', null],
    [null, null],
  ])('%s → %s', (category, language) => {
    expect(categoryLanguage(category)).toBe(language);
  });
});

describe('attributeMap', () => {
  it('keeps the attributes of a new row', () => {
    const parsed = {
      attributes: { subs: 'ptbr', resolution: '1080p' },
    } as unknown as ParsedRelease;
    expect(attributeMap(parsed)).toEqual({ subs: 'ptbr', resolution: '1080p' });
  });

  it('lifts the four aliases of a pre-T12.1 row', () => {
    const parsed = {
      subs: 'eng',
      resolution: '720p',
      codec: null,
      source: 'WEB',
    } as unknown as ParsedRelease;
    expect(attributeMap(parsed)).toEqual({
      subs: 'eng',
      resolution: '720p',
      codec: null,
      source: 'WEB',
    });
  });
});

describe('profile array matches', () => {
  it('finds a rejected substring and a missing required one, case-insensitively', () => {
    expect(findMatch('[G] Show CAMRip', ['camrip', 'watermark'])).toBe('camrip');
    expect(findMatch('[G] Show', ['camrip'])).toBeNull();
    expect(findMissing('[G] Show', ['show', 'ova'])).toBe('ova');
    expect(findMissing('[G] Show OVA', ['show', 'ova'])).toBeNull();
  });

  it('matches a preferred group as a whole token', () => {
    expect(findPreferredGroup('SubsPlease', ['subsplease'])).toBe('subsplease');
    expect(findPreferredGroup('SubsPlease', ['subs'])).toBeNull();
    expect(findPreferredGroup(null, ['subsplease'])).toBeNull();
  });
});
