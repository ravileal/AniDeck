import { describe, expect, it } from 'vitest';

import {
  isBareLanguageClause,
  languageOccurrences,
  namesAudioTrack,
  trackLanguageCodes,
} from '../src/parse/subtitle-languages.js';

/**
 * Unit coverage for the language vocabulary: what a clause states, whether a mark names an audio
 * track, and the MediaInfo `Language :` dialect.
 */

const codesOf = (clause: string): string[] =>
  [...new Set(languageOccurrences(clause).map((occurrence) => occurrence.code))].sort();

describe('languageOccurrences', () => {
  it('reads prose marks in several languages', () => {
    expect(codesOf('Legendas: Português e Spanish')).toEqual(['es', 'pt']);
  });

  it('reads a bracketed token only as a whole', () => {
    expect(codesOf('[ENG][POR-BR]')).toEqual(['en', 'pt']);
    expect(codesOf('[Multi-Sub][1080p]')).toEqual([]);
  });

  it('does not read a two-letter marker out of prose', () => {
    expect(codesOf('Legendas em português')).toEqual(['pt']);
  });
});

describe('namesAudioTrack', () => {
  it('qualifies a language that introduces an audio word', () => {
    const [occurrence] = languageOccurrences('Portuguese audio');
    expect(namesAudioTrack('Portuguese audio', occurrence!)).toBe(true);
  });

  it('keeps a language that runs into a subtitle word as a subtitle mark', () => {
    const [occurrence] = languageOccurrences('Portuguese subtitles');
    expect(namesAudioTrack('Portuguese subtitles', occurrence!)).toBe(false);
  });
});

describe('isBareLanguageClause', () => {
  it('accepts a clause that is nothing but a language', () => {
    expect(isBareLanguageClause('Portuguese (BR)', languageOccurrences('Portuguese (BR)'))).toBe(
      true,
    );
  });

  it('rejects a clause that carries other words', () => {
    expect(isBareLanguageClause('Portuguese dub', languageOccurrences('Portuguese dub'))).toBe(
      false,
    );
  });
});

describe('trackLanguageCodes', () => {
  it('reads the MediaInfo language field', () => {
    expect(trackLanguageCodes('Portuguese (Brazilian)')).toEqual(['pt']);
    expect(trackLanguageCodes('English')).toEqual(['en']);
    expect(trackLanguageCodes('pt-BR')).toEqual(['pt']);
  });
});
