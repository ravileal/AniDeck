import { describe, expect, it } from 'vitest';

import {
  InvalidTitlePatternError,
  compileTitlePattern,
  filterTitleAliases,
  matchesTitlePattern,
  namesSeries,
  normalizeTitle,
  titleMatchScore,
} from '../src/title-match.js';

describe('normalizeTitle', () => {
  it('drops the group tag, the quality tag, the checksum tag and the extension', () => {
    expect(normalizeTitle('[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv')).toBe(
      'yagate kimi ni naru 01',
    );
  });

  it('turns dots and dashes into spaces and keeps every token', () => {
    expect(normalizeTitle('Shingeki.no.Kyojin.S01E01.1080p.WEB-DL.x264-GRP')).toBe(
      'shingeki no kyojin s01e01 1080p web dl x264 grp',
    );
  });

  it('folds diacritics to the base letter', () => {
    expect(normalizeTitle('Titãs')).toBe('titas');
    expect(normalizeTitle('Ataque dos Titãs')).toBe('ataque dos titas');
    expect(normalizeTitle('Pokémon')).toBe('pokemon');
    expect(normalizeTitle('L’Attaque des Titans')).toBe('l attaque des titans');
  });

  it('drops 【…】 tags and collapses runs of spaces', () => {
    expect(normalizeTitle('【Group】  Show   -  01  【1080p】')).toBe('show 01');
  });

  it('is idempotent', () => {
    const once = normalizeTitle('[Group] Attack on Titan - 01 [1080p].mkv');
    expect(normalizeTitle(once)).toBe(once);
  });

  it('returns an empty string when nothing is left', () => {
    expect(normalizeTitle('[Group]')).toBe('');
    expect(normalizeTitle('   ')).toBe('');
  });
});

describe('compileTitlePattern', () => {
  it('compiles a literal to an unanchored, case- and accent-insensitive regex', () => {
    const pattern = compileTitlePattern('Attack on Titan');

    expect(pattern.test('attack on titan')).toBe(true);
    expect(pattern.test('attack on titan 01')).toBe(true);
    expect(pattern.test('bleach')).toBe(false);
    expect(compileTitlePattern('Titãs').test('titas')).toBe(true);
  });

  it('compiles a glob to an anchored regex tested against the normalised title', () => {
    expect(compileTitlePattern('yagate*kimi').test('yagate kimi')).toBe(true);
    expect(compileTitlePattern('yagate*kimi').test('yagate kimi ni naru')).toBe(false);
    expect(compileTitlePattern('*kimi*').test('yagate kimi ni naru')).toBe(true);

    // `attack?on titan` → `^attack.on titan$`: one optional character, anchor included.
    expect(compileTitlePattern('attack?on titan').test('attack on titan')).toBe(true);
    expect(compileTitlePattern('attack?on titan').test('attack on titan 01')).toBe(false);
  });

  it('compiles a /regex/ term and adds the i flag when absent', () => {
    const pattern = compileTitlePattern('/(aot|snk)/i');

    expect(pattern.flags).toContain('i');
    expect(pattern.test('snk')).toBe(true);
    expect(pattern.test('the aot movie')).toBe(true);
    expect(pattern.test('bleach')).toBe(false);
    expect(compileTitlePattern('/^shingeki/').test('Shingeki no Kyojin')).toBe(true);
  });

  it('throws InvalidTitlePatternError on a bad regex, carrying the term', () => {
    expect(() => compileTitlePattern('/[/')).toThrow(InvalidTitlePatternError);
    try {
      compileTitlePattern('/[/');
      throw new Error('expected compileTitlePattern to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidTitlePatternError);
      expect((error as InvalidTitlePatternError).pattern).toBe('/[/');
      expect((error as InvalidTitlePatternError).name).toBe('InvalidTitlePatternError');
    }
  });
});

describe('matchesTitlePattern', () => {
  it('matches a literal substring of the normalised title', () => {
    expect(matchesTitlePattern('[Group] Attack on Titan - 01 [1080p].mkv', 'attack on titan')).toBe(
      true,
    );
    expect(matchesTitlePattern('[Group] Attack on Titan - 01 [1080p].mkv', 'Titãs')).toBe(false);
  });

  it('matches a glob against the whole normalised title', () => {
    expect(matchesTitlePattern('Yagate Kimi', 'yagate*kimi')).toBe(true);
    expect(matchesTitlePattern('Attack on Titan', 'attack?on titan')).toBe(true);
  });

  it('matches a regex against the normalised title', () => {
    expect(matchesTitlePattern('Shingeki no Kyojin', '/(aot|snk)/i')).toBe(false);
    // Bracketed tags are dropped before matching, so the tagless release title is the one tested.
    expect(matchesTitlePattern('SnK Episode 5', '/(aot|snk)/i')).toBe(true);
    expect(matchesTitlePattern('[SnK] Episode 5', '/(aot|snk)/i')).toBe(false);
    expect(matchesTitlePattern('Shingeki.no.Kyojin.S01E01', '/^shingeki/')).toBe(true);
  });

  it('never matches an empty or punctuation-only term', () => {
    expect(matchesTitlePattern('Attack on Titan', '')).toBe(false);
    expect(matchesTitlePattern('Attack on Titan', '   ')).toBe(false);
    expect(matchesTitlePattern('Attack on Titan', '!!!')).toBe(false);
  });

  it('throws on a bad regex term', () => {
    expect(() => matchesTitlePattern('Attack on Titan', '/[/')).toThrow(InvalidTitlePatternError);
  });
});

describe('titleMatchScore', () => {
  it('scores an exact normalised match 1.0', () => {
    expect(titleMatchScore('[Group] Attack on Titan (1080p)', ['Attack on Titan'])).toEqual({
      matchedAlias: 'Attack on Titan',
      score: 1,
    });
  });

  it('scores a prefix match 0.9', () => {
    expect(titleMatchScore('Shingeki.no.Kyojin.S01E01.1080p', ['Shingeki no Kyojin'])).toEqual({
      matchedAlias: 'Shingeki no Kyojin',
      score: 0.9,
    });
  });

  it('scores an in-order token match 0.75', () => {
    expect(titleMatchScore('Shingeki no Kyojin Final Season', ['Shingeki Kyojin'])).toEqual({
      matchedAlias: 'Shingeki Kyojin',
      score: 0.75,
    });
  });

  it('scores a pattern match 0.7', () => {
    expect(titleMatchScore('Yagate Kimi ni Naru - 01', ['yagate*kimi*naru*'])).toEqual({
      matchedAlias: 'yagate*kimi*naru*',
      score: 0.7,
    });
    expect(titleMatchScore('SnK Episode 5', ['/(aot|snk)/i'])).toEqual({
      matchedAlias: '/(aot|snk)/i',
      score: 0.7,
    });
  });

  it('scores 0 for a single-token alias that is a Latin word inside the title (T18.1)', () => {
    expect(titleMatchScore('Attack on Titan', ['Titan'])).toEqual({
      matchedAlias: null,
      score: 0,
    });
  });

  it('keeps the 0.6 partial-word substring branch for a multi-token alias', () => {
    expect(titleMatchScore('Attack on Titan', ['Attack on Tit'])).toEqual({
      matchedAlias: 'Attack on Tit',
      score: 0.6,
    });
  });

  it('scores 0 and reports no alias for an unrelated title', () => {
    expect(
      titleMatchScore('Bleach - 01 [1080p]', ['Attack on Titan', 'Shingeki no Kyojin']),
    ).toEqual({ matchedAlias: null, score: 0 });
  });

  it('keeps the alias that produced the best score', () => {
    expect(
      titleMatchScore('Attack on Titan - 01 [1080p]', [
        'Shingeki no Kyojin',
        'Attack on Titan',
        'Titan',
      ]),
    ).toEqual({ matchedAlias: 'Attack on Titan', score: 0.9 });
  });

  it('scores 0 for an empty alias list', () => {
    expect(titleMatchScore('Attack on Titan', [])).toEqual({ matchedAlias: null, score: 0 });
  });
});

describe('titleMatchScore — a one-word alias reads the head or a native-script prefix (T18.1)', () => {
  const monster = ['Monster'];

  it('scores the whole title exactly 1.0', () => {
    expect(titleMatchScore('Monster', monster)).toEqual({ matchedAlias: 'Monster', score: 1 });
  });

  it('scores the real upload at the head 0.9', () => {
    expect(
      titleMatchScore('Monster (2004) 01 ~ 74 + Extra [1080p Remastered HEVC DD2.0]', monster),
    ).toEqual({ matchedAlias: 'Monster', score: 0.9 });
  });

  it('rejects a mid-title Latin word that merely spells the alias', () => {
    expect(
      titleMatchScore(
        'S-Rank Monster no "Behemoth" dakedo, Neko to Machigawarete Elf Musume no Ringo…',
        monster,
      ),
    ).toEqual({ matchedAlias: null, score: 0 });
  });

  it('rejects the alias inside a longer Latin word (the 0.6 substring branch is unreachable)', () => {
    expect(
      titleMatchScore('[Pokefans] Pocket Monsters (2023) 155 [RUS SUB, 1080p].mkv', monster),
    ).toEqual({ matchedAlias: null, score: 0 });
  });

  it('rejects another show that puts the alias at its own head', () => {
    expect(titleMatchScore('Monster Eater S01E02 1080p AMZN WEB-DL DDP2.0 H.264', monster)).toEqual(
      { matchedAlias: null, score: 0 },
    );
  });

  it('rejects a Latin word before the alias', () => {
    expect(
      titleMatchScore('[Ñ] Monogatari Series Off & Monster Season [BD 1080p]', monster),
    ).toEqual({ matchedAlias: null, score: 0 });
  });

  it('accepts the alias after the native-script name of the same show 0.75', () => {
    expect(titleMatchScore('犬夜叉 Inuyasha 2000 WEB-DL 1080p H264 AAC', ['Inuyasha'])).toEqual({
      matchedAlias: 'Inuyasha',
      score: 0.75,
    });
  });

  it('rejects the alias after a Latin word in a different show', () => {
    expect(
      titleMatchScore(
        '[AcceptableSubs] Yashahime Princess Half-Demon Episode 1 – INUYASHA SINCE THEN',
        ['Inuyasha'],
      ),
    ).toEqual({ matchedAlias: null, score: 0 });
  });

  it('still lets a pattern ask for the fuzzy match the literal no longer gives', () => {
    // A glob is anchored to the whole normalised title, so `monster*` covers the head …
    expect(
      titleMatchScore('Monster (2004) 01 ~ 74 + Extra [1080p Remastered HEVC DD2.0]', ['monster*']),
    ).toEqual({ matchedAlias: 'monster*', score: 0.7 });
    // … while a regex is unanchored and reaches the `Pocket Monsters` title the literal rejects.
    expect(
      titleMatchScore('[Pokefans] Pocket Monsters (2023) 155 [RUS SUB, 1080p].mkv', ['/monster/']),
    ).toEqual({ matchedAlias: '/monster/', score: 0.7 });
  });
});

describe('titleMatchScore — extra words after the alias (T15.1)', () => {
  const aliases = ['Sousou no Frieren', "Frieren: Beyond Journey's End"];

  it('rejects a spinoff that appends its own title after the alias', () => {
    expect(
      titleMatchScore(
        '[Piyoko] Sousou no Frieren - Marumaru no Mahou (Mini Anime) - 01 [WEB 1080p YT VP9 AAC 2.0]',
        aliases,
      ),
    ).toEqual({ matchedAlias: null, score: 0 });
  });

  it.each([
    'Sousou.No.Frieren.S01.MULTi.1080p.BluRay.x265-KAF',
    '[SubsPlease] Sousou no Frieren (01-28) (1080p) [V2] [Batch]',
    '[AUTISM] Sousou no Frieren - S01v2 (BD Remux 1080p AVC FLAC/TrueHD/AAC 2.0/5.1) [Dual-Audio, Multi-Audio, Multi-Sub] (English, 汉语, Filipino, Français, Deutsch, हिंदी, Bahasa Indonesia, Italiano, 한국어, Português, Русский, Español, ภาษาไทย, Tiếng Việt Dubs)',
    '[Xspitfire911] Sousou No Frieren S01 + S02 BDRIP 1080p X265 10bit VOSTFR',
    '[WF] Sousou no Frieren (S01) [BD 1080p x265 OPUS][DUAL][PT-BR JAP] (Frieren: Beyond Journey\u2019s End)',
    '[WF] Sousou no Frieren (Frieren: Beyond Journey\u2019s End) S01 [1080p WEB CR x264 AAC][DUAL] [JAP PT-BR]',
    "[Judas] Sousou no Frieren (Frieren: Beyond Journey's End) - S02E10 [1080p][HEVC x265 10bit][Multi-Subs] (Weekly)",
    "Frieren: Beyond Journey's End (Sousou no Frieren) - S01 (YT WEB-DL 720p VP9 Opus) (Muse/Telesuccess Filipino English dub)",
  ])('keeps the measured reference row %s', (title) => {
    const match = titleMatchScore(title, aliases);
    expect(match.score).toBeGreaterThan(0);
    expect(match.matchedAlias).not.toBeNull();
  });

  it('reads a film marker as the format, not as another show', () => {
    const movie = ['Yagate Kimi ni Naru'];

    // `the Movie` names the format of the same entry: a MOVIE series is released exactly like this.
    expect(
      titleMatchScore('[SubsPlease] Yagate Kimi ni Naru the Movie [1080p][PT-BR]', movie).score,
    ).toBeGreaterThan(0);
    expect(
      titleMatchScore('[Group] Yagate Kimi ni Naru Movie [BD 1080p]', movie).score,
    ).toBeGreaterThan(0);
    expect(
      titleMatchScore('[Group] Yagate Kimi ni Naru Gekijouban [BD 1080p]', movie).score,
    ).toBeGreaterThan(0);
    // The marker is not a licence for any word after the alias.
    expect(titleMatchScore('[Piyoko] Yagate Kimi ni Naru the Spinoff - 01', movie)).toEqual({
      matchedAlias: null,
      score: 0,
    });
  });

  it('keeps a title that lists several names separated by a pipe', () => {
    expect(
      titleMatchScore(
        "[Arg0] Frieren: Beyond Journey's End (2023) - S01E01 v3 (WEB 1080p HEVC x265 E-AC-3) [Dual-Audio] | Sousou no Frieren | Frieren at the Funeral",
        aliases,
      ).score,
    ).toBeGreaterThan(0);
  });
});

describe('titleMatchScore — edition qualifiers and the native title (T35.1)', () => {
  const fixd = '[Fixd] NANA 1-47 DVD Original EDs edition v2 (DVD 720x480 h264 AC3-FLAC)';
  const native = 'NANA (2006) ナナ [Dual Audio] [HEVC] [1080p] [BDRip]';

  it('scores the Fixd edition row 0.9: every remainder token qualifies the alias', () => {
    expect(titleMatchScore(fixd, ['NANA'])).toEqual({ matchedAlias: 'NANA', score: 0.9 });
  });

  it('scores the native row 1.0 once the native title is in the alias list', () => {
    expect(titleMatchScore(native, ['NANA', 'NANA-ナナ-'])).toEqual({
      matchedAlias: 'NANA-ナナ-',
      score: 1,
    });
  });

  it('scores the native row 0 without the native title in the alias list', () => {
    expect(titleMatchScore(native, ['NANA'])).toEqual({ matchedAlias: null, score: 0 });
  });

  it('still rejects a remainder that names another release', () => {
    // `soundtrack` is not filler, and an edition qualifier does not license it as a group suffix.
    expect(titleMatchScore('NANA Original Soundtrack', ['NANA'])).toEqual({
      matchedAlias: null,
      score: 0,
    });
    // The measured spinoff: `marumaru`, `mahou` and `mini` are not filler either.
    expect(
      titleMatchScore(
        '[Piyoko] Sousou no Frieren - Marumaru no Mahou (Mini Anime) - 01 [WEB 1080p YT VP9 AAC 2.0]',
        ['Sousou no Frieren'],
      ),
    ).toEqual({ matchedAlias: null, score: 0 });
  });
});

describe('filterTitleAliases', () => {
  const synonyms = [
    'SnK',
    'AoT',
    'Ataque a los Titanes',
    'Ataque dos Titãs',
    "L'Attacco dei Giganti",
    'מתקפת הטיטאנים',
    '进击的巨人',
    "L'Attaque des Titans",
    'الهجوم على العمالقة',
    'ผ่าพิภพไททัน',
    'حمله به تایتان',
    'Ataque de Titãs',
    'Atak Tytanów',
    'Атака титанов',
    'Đại Chiến Titan',
  ];

  it('keeps romaji, english and the usable abbreviations of the measured AniList list', () => {
    expect(filterTitleAliases('Shingeki no Kyojin', 'Attack on Titan', synonyms)).toEqual([
      'Shingeki no Kyojin',
      'Attack on Titan',
      'SnK',
      'AoT',
    ]);
  });

  it('orders romaji first, then english, then synonyms in AniList order', () => {
    expect(
      filterTitleAliases('Shingeki no Kyojin', 'Attack on Titan', ['Eren', 'Titanes']),
    ).toEqual(['Shingeki no Kyojin', 'Attack on Titan', 'Eren', 'Titanes']);
  });

  it('trims, drops empties and de-duplicates case-insensitively', () => {
    expect(
      filterTitleAliases(' Shingeki no Kyojin ', 'attack on titan', [
        ' ',
        'Shingeki no Kyojin',
        'ATTACK ON TITAN',
        'SnK',
      ]),
    ).toEqual(['Shingeki no Kyojin', 'attack on titan', 'SnK']);
  });

  it('accepts a null english title', () => {
    expect(filterTitleAliases('Shingeki no Kyojin', null, ['SnK'])).toEqual([
      'Shingeki no Kyojin',
      'SnK',
    ]);
  });

  it('drops a multi-word synonym that is neither an abbreviation nor a near-variant', () => {
    const aliases = filterTitleAliases('Shingeki no Kyojin', 'Attack on Titan', [
      'Ataque a los Titanes',
      "L'Attacco dei Giganti",
    ]);

    expect(aliases).toEqual(['Shingeki no Kyojin', 'Attack on Titan']);
  });

  it('keeps a multi-word near-variant once 60% of its tokens are title tokens', () => {
    expect(
      filterTitleAliases('Shingeki no Kyojin', 'Attack on Titan', [
        'Shingeki no Kyojin Final Season',
        'Shingeki no Kyojin: The Final Season',
      ]),
    ).toEqual(['Shingeki no Kyojin', 'Attack on Titan', 'Shingeki no Kyojin Final Season']);
  });

  it('keeps a single-token synonym as an abbreviation', () => {
    expect(filterTitleAliases('Shingeki no Kyojin', null, ['Kyojin', 'AoT:S4'])).toEqual([
      'Shingeki no Kyojin',
      'Kyojin',
      'AoT:S4',
    ]);
  });

  it('drops every non-Latin script synonym', () => {
    const aliases = filterTitleAliases('Shingeki no Kyojin', 'Attack on Titan', [
      '進撃の巨人',
      '진격의 거인',
      'Атака титанов',
      'الهجوم على العمالقة',
      'מתקפת הטיטאנים',
      'ผ่าพิภพไททัน',
      'Επίθεση των Τιτάνων',
    ]);

    expect(aliases).toEqual(['Shingeki no Kyojin', 'Attack on Titan']);
  });

  it('pushes the native title right after romaji and english, before the synonyms (T35.1)', () => {
    expect(
      filterTitleAliases('Shingeki no Kyojin', 'Attack on Titan', ['SnK'], '進撃の巨人'),
    ).toEqual(['Shingeki no Kyojin', 'Attack on Titan', '進撃の巨人', 'SnK']);
  });

  it('adds nothing when the native title is empty or equals the romaji', () => {
    expect(filterTitleAliases('NANA', null, [], 'NANA')).toEqual(['NANA']);
    expect(filterTitleAliases('NANA', null, [], '  ')).toEqual(['NANA']);
    expect(filterTitleAliases('NANA', null, [], null)).toEqual(['NANA']);
  });

  it('keeps a non-Latin native title while still dropping a non-Latin synonym', () => {
    expect(filterTitleAliases('NANA', null, ['ナナ'], 'NANA-ナナ-')).toEqual([
      'NANA',
      'NANA-ナナ-',
    ]);
  });
});

/**
 * T19.1: the identity gate the read path and the scorer share. It answers the same question
 * `scoreRelease` asks before it writes `title_mismatch`, so "not stored" and "not served" cannot
 * disagree; an empty alias list is no gate, exactly like a pre-T9.2 profile.
 */
describe('namesSeries', () => {
  const ALIASES = ['Sword Art Online', 'SAO'];

  it('accepts a title that names the series, whatever the group or quality tags', () => {
    expect(namesSeries('[SubsPlease] Sword Art Online - 07 [1080p][PT-BR]', ALIASES)).toBe(true);
    expect(namesSeries('SAO S01E07 1080p WEB-DL', ALIASES)).toBe(true);
  });

  it('refuses a title that names another show, the case the stale rows are made of', () => {
    expect(namesSeries('[HiroSubs] A Hundred Scenes of AWAJIMA S01E07 [1080p]', ALIASES)).toBe(
      false,
    );
    expect(namesSeries('[Group] Kimi no Na wa - 01', ALIASES)).toBe(false);
  });

  it('is no gate at all without aliases', () => {
    expect(namesSeries('[Group] Kimi no Na wa - 01', [])).toBe(true);
  });

  it('agrees with titleMatchScore on the boundary that decides the verdict', () => {
    const title = '[HiroSubs] A Hundred Scenes of AWAJIMA S01E07 [1080p]';
    expect(namesSeries(title, ALIASES)).toBe(titleMatchScore(title, ALIASES).score > 0);
  });
});
