import { describe, expect, it } from 'vitest';

import { normalizeGlob, normalizeTitle } from '../src/title-match/normalize.js';
import { isTitlePattern } from '../src/title-match/pattern.js';
import { containsTokenSequence, remainderQualifiesAlias } from '../src/title-match/remainder.js';
import { ARTICLE_TOKEN, EDITION_QUALIFIERS, isFillerToken } from '../src/title-match/vocabulary.js';
import { escapeRegExp, splitRegexLiteral } from '../src/pattern-syntax.js';

/**
 * Unit coverage for the modules the matcher was split into, one describe per responsibility.
 *
 * These are the seams: normalisation, the term shapes, the vocabulary and the remainder rule. The
 * tier prices themselves are pinned in `title-match-tiers.spec.ts`; here the question is what each
 * part considers a token/shape/syntax before any scoring happens.
 */

describe('normalize — the fold pass', () => {
  it('drops the media extension only at the end of the title', () => {
    expect(normalizeTitle('Show - 01 [1080p].mkv')).toBe('show 01');
    expect(normalizeTitle('Show.mkv.1080p')).toBe('show mkv 1080p');
  });

  it('turns every non-letter, non-digit character into a space', () => {
    // A parenthesised block is dropped whole, so `(S2)` never reaches the punctuation pass.
    expect(normalizeTitle('Re:Zero — kara Hajimeru S2!')).toBe('re zero kara hajimeru s2');
    expect(normalizeTitle('Re:Zero — kara Hajimeru (S2)')).toBe('re zero kara hajimeru');
  });

  it('folds the glob variant without eating the wildcards', () => {
    expect(normalizeGlob('[Group] Yagate*Kimi? (1080p)')).toBe('yagate*kimi?');
    expect(normalizeGlob('【x】 A*B')).toBe('a*b');
  });
});

describe('pattern — the term shapes', () => {
  it('treats a /body/flags term as a pattern and a bare path as a literal', () => {
    expect(isTitlePattern('/aot|snk/i')).toBe(true);
    expect(isTitlePattern('aot/snk')).toBe(false);
    expect(isTitlePattern('yagate*kimi')).toBe(true);
    expect(isTitlePattern('attack?on titan')).toBe(true);
  });
});

describe('pattern-syntax — the literal splitter', () => {
  it('reads the body and the flags of a literal, and only when the shape holds', () => {
    expect(splitRegexLiteral('/ab/i')).toEqual({ body: 'ab', flags: 'i' });
    expect(splitRegexLiteral('/[/')).toEqual({ body: '[', flags: '' });
    expect(splitRegexLiteral('a/b')).toBeNull();
    expect(splitRegexLiteral('//')).toBeNull();
    expect(splitRegexLiteral('/')).toBeNull();
  });

  it('escapes the regex metacharacters and leaves the rest alone', () => {
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
    expect(escapeRegExp('Attack on Titan')).toBe('Attack on Titan');
  });
});

describe('vocabulary — filler words and shapes', () => {
  it.each(['s02', 'e10', 's01v2', '1080p', '10bit', 'x265', 'flac', 'batch', 'ova', 'complete'])(
    'reads %s as a qualifier',
    (token) => {
      expect(isFillerToken(token)).toBe(true);
    },
  );

  it.each(['nana', 'soundtrack', 'kaf', '1024x768', 'the'])('reads %s as a name', (token) => {
    expect(isFillerToken(token)).toBe(false);
  });

  it('keeps an edition qualifier in the vocabulary but out of the technical tail', () => {
    expect(isFillerToken('original')).toBe(true);
    expect(EDITION_QUALIFIERS.has('original')).toBe(true);
    expect(isFillerToken(ARTICLE_TOKEN)).toBe(false);
  });
});

describe('remainder — what may follow an alias', () => {
  const aliases = ['Sousou no Frieren'];

  it.each([[[]], [['1080p']], [['s01', 'v2', '10bit']], [['x265', 'kaf']], [['the', 'movie']]])(
    'accepts %j',
    (tokens) => {
      expect(remainderQualifiesAlias(tokens, aliases)).toBe(true);
    },
  );

  it.each([
    [['marumaru', 'mahou', 'mini']],
    [['original', 'soundtrack']],
    [['1080p', 'kaf', 'extra']],
  ])('rejects %j', (tokens) => {
    expect(remainderQualifiesAlias(tokens, aliases)).toBe(false);
  });

  it('reads a token run of another alias of the same series as a qualifier', () => {
    expect(
      remainderQualifiesAlias(
        ['frieren', 'beyond', 'journey', 's', 'end'],
        ['Sousou no Frieren', "Frieren: Beyond Journey's End"],
      ),
    ).toBe(true);
  });
});

describe('remainder — token runs', () => {
  it('finds an alias token run in order, and only in order', () => {
    expect(containsTokenSequence(['shingeki', 'no', 'kyojin'], ['shingeki', 'kyojin'])).toBe(true);
    expect(containsTokenSequence(['shingeki', 'no', 'kyojin'], ['kyojin', 'shingeki'])).toBe(false);
  });

  it('never matches an empty run', () => {
    expect(containsTokenSequence(['a', 'b'], [])).toBe(false);
  });
});
