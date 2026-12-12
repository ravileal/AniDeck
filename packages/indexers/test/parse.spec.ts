import { describe, expect, it } from 'vitest';

import { parseDescriptionPage } from '../src/description.js';
import { descriptionSubtitleVerdict, detectGroup, detectSubs, parseRelease } from '../src/parse.js';
import {
  DEFAULT_VALUE_SETS,
  createScoringValueSets,
  type AttributeRule,
  type AttributeSet,
  type ScoringValueSets,
} from '../src/values.js';

/**
 * Unit coverage for the release parser. Real-world titles live in `fixtures/releases/` and are
 * exercised by `release-fixtures.spec.ts`; these cases pin one rule each so a regression names the
 * broken rule instead of a whole feed.
 */

describe('parseRelease — resolution', () => {
  it.each([
    ['[Group] Show - 01 [480p]', '480p'],
    ['[Group] Show - 01 [720p]', '720p'],
    ['[Group] Show - 01 [1080p]', '1080p'],
    ['[Group] Show - 01 [2160p]', '2160p'],
    ['[Group] Show - 01 [4K]', '2160p'],
    ['[Group] Show - 01 [UHD]', '2160p'],
    ['[Group] Show - 01 [FHD]', '1080p'],
    ['[Group] Show - 01 [1920x1080]', '1080p'],
    ['[Group] Show - 01 [1280x720]', '720p'],
    ['[Group] Show - 01 [854x480]', '480p'],
    ['[Group] Show - 01', null],
  ])('%s → %s', (title, expected) => {
    expect(parseRelease(title).resolution).toBe(expected);
  });
});

describe('parseRelease — source and codec', () => {
  it.each([
    ['[Group] Show - 01 [BD][1080p]', 'BD'],
    ['[Group] Show - 01 [BDRip][1080p]', 'BD'],
    ['[Group] Show - 01 [Blu-Ray][1080p]', 'BD'],
    ['[Group] Show - 01 [WEB-DL][1080p]', 'WEB'],
    ['[Group] Show - 01 [WEBRip][1080p]', 'WEB'],
    ['[Group] Show - 01 [CR][1080p]', 'WEB'],
    ['[Group] Show - 01 [DVD][480p]', 'DVD'],
    ['[Group] Show - 01 [HDTV][1080p]', 'TV'],
    ['[Group] Show - 01 [1080p]', null],
  ])('%s → %s', (title, expected) => {
    expect(parseRelease(title).source).toBe(expected);
  });

  it.each([
    ['[Group] Show - 01 [AV1][1080p]', 'av1'],
    ['[Group] Show - 01 [HEVC][1080p]', 'h265'],
    ['[Group] Show - 01 [x265][1080p]', 'h265'],
    ['[Group] Show - 01 [H.265][1080p]', 'h265'],
    ['[Group] Show - 01 [x264][1080p]', 'h264'],
    ['[Group] Show - 01 [AVC][1080p]', 'h264'],
    ['[Group] Show - 01 [H264][1080p]', 'h264'],
    ['[Group] Show - 01 [1080p]', null],
  ])('%s → %s', (title, expected) => {
    expect(parseRelease(title).codec).toBe(expected);
  });
});

describe('parseRelease — audio tracks', () => {
  it('reports no tracks for a title that declares none', () => {
    expect(parseRelease('[Group] Show - 01 [1080p]').audio).toEqual([]);
  });

  it('detects a Japanese track', () => {
    expect(parseRelease('[Group] Show - 01 [1080p][JPN]').audio).toEqual(['jpn']);
  });

  it('detects an English dub without treating "Eng Sub" as English audio', () => {
    expect(parseRelease('[Group] Show - 01 [1080p][Eng Dub]').audio).toEqual(['eng']);
    expect(parseRelease('[Group] Show - 01 [1080p][Eng Sub]').audio).toEqual([]);
  });

  it('detects a PT-BR dub', () => {
    expect(parseRelease('[Group] Show - 01 [1080p][Dublado]').audio).toEqual(['ptbr']);
    expect(parseRelease('[Group] Show - 01 [1080p][Áudio PT-BR]').audio).toEqual(['ptbr']);
  });

  it('expands Dual Audio into jpn + eng, or jpn + ptbr when PT-BR is declared', () => {
    expect(parseRelease('[Group] Show - 01 [1080p][Dual Audio]').audio).toEqual(['jpn', 'eng']);
    expect(parseRelease('[Group] Show - 01 [1080p][PT-BR][Dual Audio]').audio).toEqual([
      'jpn',
      'ptbr',
    ]);
  });

  it('collapses Multi Audio to the multi track', () => {
    expect(parseRelease('[Group] Show - 01 [1080p][Multi Audio]').audio).toEqual(['multi']);
  });

  it('returns tracks in a stable order', () => {
    expect(parseRelease('[Group] Show - 01 [1080p][English Dub][Japanese]').audio).toEqual([
      'jpn',
      'eng',
    ]);
  });
});

describe('parseRelease — group detection', () => {
  it('reads the leading bracket token', () => {
    expect(parseRelease('[Erai-raws] Show - 01 [1080p]').group).toBe('Erai-raws');
    expect(parseRelease('[ToonsHub] Show S01E01 [1080p]').group).toBe('ToonsHub');
    expect(parseRelease('[DSNP] Show - 01 [1080p]').group).toBe('DSNP');
  });

  it('reads the full-width bracket token', () => {
    expect(parseRelease('【喵萌奶茶屋】Show - 01 [1080p]').group).toBe('喵萌奶茶屋');
  });

  it('reads a trailing -GROUP suffix', () => {
    expect(parseRelease('Show.S01E01.1080p.WEB-DL.x264-GROUP').group).toBe('GROUP');
    expect(parseRelease('Show - 01 [1080p] - SubsPlease').group).toBe('SubsPlease');
  });

  it('reads a suffix glued to a codec token', () => {
    expect(parseRelease('Show.S02.1080p.BluRay.x265-KAF').group).toBe('KAF');
  });

  it('skips a leading technical bracket instead of calling it a group', () => {
    expect(parseRelease('[1080p] Show - 01 [BD]').group).toBeNull();
    expect(parseRelease('[BD] Show - 01 [1080p]').group).toBeNull();
    expect(parseRelease('[Multi-Subs] Show - 01 [1080p]').group).toBeNull();
  });

  it('never guesses a group from a title word', () => {
    expect(parseRelease('Show - 01 [1080p]').group).toBeNull();
    expect(parseRelease('Yagate Kimi ni Naru - 13 [1080p]').group).toBeNull();
  });

  it('rejects technical suffixes such as WEB-DL and Dual-Audio', () => {
    expect(detectGroup('Show.S01E01.1080p.WEB-DL')).toBeNull();
    expect(detectGroup('Show - 01 [1080p] Dual-Audio')).toBeNull();
    expect(detectGroup('Show - 01 [1080p] - 13')).toBeNull();
  });

  it('rejects a lower-case dictionary suffix', () => {
    expect(detectGroup('Show - the movie')).toBeNull();
    expect(detectGroup('Show - v2')).toBeNull();
  });
});

describe('parseRelease — season and episodes', () => {
  it('parses S01E03', () => {
    const parsed = parseRelease('[Group] Show S01E03 [1080p]');
    expect(parsed.season).toBe(1);
    expect(parsed.episodes).toEqual([3]);
    expect(parsed.isSeasonPack).toBe(false);
  });

  it('parses "S1 - 03" without reading it as a 1–3 range', () => {
    const parsed = parseRelease('[Group] Show S1 - 03 [1080p]');
    expect(parsed.season).toBe(1);
    expect(parsed.episodes).toEqual([3]);
  });

  it('expands a 01-13 range into a batch', () => {
    const parsed = parseRelease('[Group] Show 01-13 [1080p]');
    expect(parsed.episodes).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(parsed.isBatch).toBe(true);
    expect(parsed.isSeasonPack).toBe(true);
  });

  it('expands E01-E12', () => {
    expect(parseRelease('[Group] Show E01-E12 [1080p]').episodes).toHaveLength(12);
  });

  it('parses 01v2 and keeps the version', () => {
    const parsed = parseRelease('[Group] Show - 01v2 [1080p]');
    expect(parsed.episodes).toEqual([1]);
    expect(parsed.version).toBe(2);
  });

  it('ignores an attached version that belongs to episode 0', () => {
    expect(parseRelease('[Group] Show - 00v2 [1080p]').episodes).toEqual([]);
  });

  it('keeps only the start of a reversed or absurd range', () => {
    expect(parseRelease('[Group] Show S01E05-E02 [1080p]').episodes).toEqual([5]);
    expect(parseRelease('[Group] Show 01-3000 [1080p]').episodes).toEqual([1]);
    expect(parseRelease('[Group] Show 13-05 [1080p]').episodes).toEqual([13]);
  });

  it('falls back to the first in-range number when a range is not usable', () => {
    expect(parseRelease('[Group] Show 00-13 [1080p]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show 3000-3002 [1080p]').episodes).toEqual([3000]);
  });

  it('ignores episode 0', () => {
    expect(parseRelease('[Group] Show S01E00 [1080p]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show Episode 0 [1080p]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show E00 [1080p]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show 0 [1080p]').episodes).toEqual([]);
  });

  it('reads a standalone or worded version number', () => {
    expect(parseRelease('[Group] Show v2 [1080p]').version).toBe(2);
    expect(parseRelease('[Group] Show Version 3 [1080p]').version).toBe(3);
    expect(parseRelease('[Group] Show v0 [1080p]').version).toBe(1);
  });

  it('parses an episode glued to a version suffix', () => {
    const parsed = parseRelease('[KiyoshiiSubs] One Piece - 1179v1 [1080p][H.265]');
    expect(parsed.episodes).toEqual([1179]);
    expect(parsed.version).toBe(1);
  });

  it('parses "Episode 5" and "EP5"', () => {
    expect(parseRelease('[Group] Show Episode 5 [1080p]').episodes).toEqual([5]);
    expect(parseRelease('[Group] Show EP5 [1080p]').episodes).toEqual([5]);
  });

  it('marks a season pack without an episode number', () => {
    const parsed = parseRelease('[Group] Show Season 2 [1080p]');
    expect(parsed.season).toBe(2);
    expect(parsed.episodes).toEqual([]);
    expect(parsed.isSeasonPack).toBe(true);
  });

  it('parses "2nd Season"', () => {
    expect(parseRelease('[Group] Show 2nd Season [1080p]').season).toBe(2);
  });

  it('marks an explicit batch marker', () => {
    expect(parseRelease('[Group] Show [1080p] (Batch)').isBatch).toBe(true);
  });

  it('does not read bit depth or audio channel notation as an episode', () => {
    expect(parseRelease('[Group] Show [1080p][10-bit][AAC]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1080p][DDP5.1][x264]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1080p][AAC2.0][HEVC]').episodes).toEqual([]);
    // Spaced, slashed and bare channel notation is audio, not an episode (T15.1).
    expect(parseRelease('[Group] Show [1080p][AAC 2.0/5.1]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1080p][DDP 5.1]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1080p][5.1]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1080p][7.1]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1080p][2.0]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1080p][x264/x265 10bit]').episodes).toEqual([]);
  });

  it('reads the measured remux pack as a season pack, not as episode 5', () => {
    const title =
      '[AUTISM] Sousou no Frieren - S01v2 (BD Remux 1080p AVC FLAC/TrueHD/AAC 2.0/5.1) ' +
      '[Dual-Audio, Multi-Audio, Multi-Sub] (English, 汉语, Filipino, Français, Deutsch, हिंदी, ' +
      'Bahasa Indonesia, Italiano, 한국어, Português, Русский, Español, ภาษาไทย, Tiếng Việt Dubs)';
    const parsed = parseRelease(title);

    expect(parsed.episodes).toEqual([]);
    expect(parsed.isSeasonPack).toBe(true);
    expect(parsed.season).toBe(1);
    expect(parsed.version).toBe(2);
  });

  it('ignores years, resolutions, checksum-like hashes and volume labels', () => {
    expect(parseRelease('[Group] Show (2026) [1080p]').episodes).toEqual([]);
    expect(parseRelease('[Group] Show [1920x1080]').episodes).toEqual([]);
    expect(parseRelease('[Asenshi] Show - Volume 4 [BD 720p AAC] Patch').episodes).toEqual([]);
    expect(parseRelease('[Asenshi] Show - 12 [0A3969DE].mkv').episodes).toEqual([12]);
  });

  it('does not read a film number as episode 1 (SC-D1 measured titles)', () => {
    const bebop = parseRelease(
      "[Judas] Cowboy Bebop - Movie 01 (Knockin' on Heaven's Door) [BD 1080p][HEVC x265 10bit][Multi-Audio][Multi-Subs]",
    );
    expect(bebop.episodes).toEqual([]);
    expect(bebop.isSeasonPack).toBe(false);

    const infinityCastle = parseRelease(
      '[Feibanyama] Demon Slayer Kimetsu no Yaiba Infinity Castle [BILIBILI WebRip 2160p HEVC AAC Multi-Audio Multi-Subs] (Kimetsu no Yaiba: Mugenjou-hen Movie 1 - Akaza Sairai)',
    );
    expect(infinityCastle.episodes).toEqual([]);
    expect(infinityCastle.isSeasonPack).toBe(false);

    // The TV episode right next to those films still parses as episode 1.
    expect(parseRelease('[Group] Show - 01 [1080p]').episodes).toEqual([1]);
  });

  it('does not read a final-season part number as S1E1 (SC-D2 measured title)', () => {
    const parsed = parseRelease(
      '[BlurayDesuYo] Shingeki no Kyojin (The Final Season) - Part 1 (BD 1920x1080 x264 10bit FLAC)',
    );
    expect(parsed.episodes).toEqual([]);
    expect(parsed.season).toBeNull();
    expect(parsed.isSeasonPack).toBe(false);

    // A plain numbered season pack and a plain episode still parse as themselves.
    expect(parseRelease('[Group] Show S01 [1080p]').isSeasonPack).toBe(true);
    expect(parseRelease('[Group] Show - 01 [1080p]').episodes).toEqual([1]);
  });

  it('does not parse a year-bearing film without the word movie as a pack (SC-D5)', () => {
    const film = parseRelease(
      '[Trix] Spirited Away (2001) [Dual Audio] [Multi Subs] (BD 1080p AV1) - Sen to Chihiro no Kamikakushi - Le Voyage de Chihiro VF-VOSTFR',
    );
    expect(film.episodes).toEqual([]);
    expect(film.isSeasonPack).toBe(false);
    expect(film.isBatch).toBe(false);

    // The measured year-bearing season pack keeps its pack class.
    const pack = parseRelease(
      '[WF] Sousou no Frieren 2nd Season [BD 1080p x265 OPUS AAC][DUAL][PT-BR]',
    );
    expect(pack.episodes).toEqual([]);
    expect(pack.isSeasonPack).toBe(true);
  });

  it('returns no episodes for a title without a number', () => {
    const parsed = parseRelease('[Group] Show [1080p]');
    expect(parsed.episodes).toEqual([]);
    // T9.8: unnumbered and with no season marker, this release carries the season (see the
    // dedicated describe below); a movie/special marker is what keeps a row out of the pack class.
    expect(parsed.isSeasonPack).toBe(true);
    expect(parsed.isBatch).toBe(false);
  });
});

describe('parseRelease — an unnumbered release carries the season (T9.8 defect)', () => {
  it('reads the measured PT-BR release as a whole-season pack', () => {
    const parsed = parseRelease('[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Naru');

    expect(parsed.episodes).toEqual([]);
    expect(parsed.season).toBeNull();
    expect(parsed.isSeasonPack).toBe(true);
    expect(parsed.isBatch).toBe(false);
    expect(parsed.subs).toBe('ptbr');
    expect(parsed.group).toBe('BD_SUBS');
  });

  it.each([
    // The T9.8 movie fixture: the word that keeps it out of the pack class.
    '[Erai-raws] Shingeki no Kyojin Kanketsu-hen - The Last Attack - Movie [1080p][Multi-Sub]',
    '[Group] Show - Filme [1080p][PT-BR]',
    '[Group] Show - Le Film [1080p]',
    '[Group] Show 劇場版 [BD 1080p]',
    '[Group] Show OVA [1080p]',
    '[Group] Show OAD [1080p]',
    '[Group] Show Special [1080p]',
    '[Group] Show SP [1080p]',
    '[Group] Show Recap [1080p]',
    '[Group] Show 総集編 [1080p]',
    '[Group] Show NCOP [1080p]',
    '[Group] Show - PV [1080p]',
  ])('keeps a short-form release unnumbered and non-pack: %s', (title) => {
    const parsed = parseRelease(title);

    expect(parsed.episodes).toEqual([]);
    expect(parsed.isSeasonPack).toBe(false);
    expect(parsed.isBatch).toBe(false);
  });

  it('does not read SP out of a longer token', () => {
    // `Spy` and `[SubsPlease]` contain the letters, not the token: both must stay ordinary titles.
    expect(parseRelease('[SubsPlease] Spy x Family [1080p][PT-BR]').isSeasonPack).toBe(true);
    expect(parseRelease('[Group] Show Spoilers [1080p]').isSeasonPack).toBe(true);
  });

  it('keeps a season marker as a pack and an episode number as an episode', () => {
    // The second and first pack cases are unchanged; the new one only fills the gap between them.
    expect(parseRelease('[Group] Show S01 [1080p]').isSeasonPack).toBe(true);
    expect(parseRelease('[Group] Show - 05 [1080p]').isSeasonPack).toBe(false);
    expect(parseRelease('[Group] Show S01E05 [1080p]').isSeasonPack).toBe(false);
  });
});

describe('parseRelease — subtitle verdict table', () => {
  it.each([
    ['[Group] Show - 01 [1080p][PT-BR]', 'ptbr'],
    ['[Group] Show - 01 [1080p][PTBR]', 'ptbr'],
    ['[Group] Show - 01 [1080p][Português]', 'ptbr'],
    ['[Group] Show - 01 [1080p][Portuguese]', 'ptbr'],
    ['[Group] Show - 01 [1080p][Brazilian]', 'ptbr'],
    ['[Group] Show - 01 [1080p][Multi-Subs]', 'multi'],
    ['[Group] Show - 01 [1080p][MultiSub]', 'multi'],
    ['[Group] Show - 01 [1080p][MultiSubs]', 'multi'],
    ['[Erai-raws] Show - 01 [1080p]', 'multi'],
    ['[Group] Show - 01 [1080p][Raw]', 'raw'],
    ['[Group] Show - 01 [1080p] RAW', 'raw'],
    ['[Group] Show - 01 [1080p][Eng Sub]', 'eng'],
    ['[Group] Show - 01 [1080p][English Subs]', 'eng'],
    ['[Group] Show - 01 [1080p][CR]', 'eng'],
    ['[Group] Show - 01 [1080p][Crunchyroll]', 'eng'],
    // `MULTi` and its audio neighbours are audio tags: they claim no subtitle language (T15.1).
    ['[Group] Show - 01 [1080p][Multi]', 'unknown'],
    ['Sousou.No.Frieren.S01.MULTi.1080p.BluRay.x265-KAF', 'unknown'],
    ['[Group] Show - 01 [1080p][MULTi-Audio]', 'unknown'],
    ['[Group] Show - 01 [1080p][Dual-Audio]', 'unknown'],
    ['[Group] Show - 01 [1080p]', 'unknown'],
  ])('%s → %s', (title, expected) => {
    expect(detectSubs(title)).toBe(expected);
    expect(parseRelease(title).subs).toBe(expected);
  });

  it('does not treat ToonsHub or DSNP alone as PT-BR', () => {
    expect(detectSubs('[ToonsHub] Show S01E01 [1080p]')).toBe('unknown');
    expect(detectSubs('[DSNP] Show - 01 [1080p]')).toBe('unknown');
  });

  it('let ToonsHub and DSNP become ptbr only with an explicit PT-BR token', () => {
    expect(detectSubs('[ToonsHub] Show S01E01 [1080p][PT-BR]')).toBe('ptbr');
    expect(detectSubs('[DSNP] Show - 01 [1080p][Português]')).toBe('ptbr');
  });

  it('keeps CR from overriding an explicit PT-BR declaration', () => {
    expect(detectSubs('[Group] Show - 49 [WEB-DL CR 1080p][PT-BR]')).toBe('ptbr');
  });

  it('does not read Multi Audio as multi-subs', () => {
    expect(detectSubs('[Group] Show - 01 [1080p][Multi Audio]')).toBe('unknown');
  });

  it('does not read a dub list as subtitle evidence (T15.1)', () => {
    const autism =
      '[AUTISM] Sousou no Frieren - S01v2 (BD Remux 1080p AVC FLAC/TrueHD/AAC 2.0/5.1) [Dual-Audio, Multi-Audio, Multi-Sub] (English, 汉语, Filipino, Français, Deutsch, हिंदी, Bahasa Indonesia, Italiano, 한국어, Português, Русский, Español, ภาษาไทย, Tiếng Việt Dubs)';

    // `Português` sits in the list of **dubs**: it is an audio track, not a subtitle claim. The
    // release does carry multi-sub tracks, which is all the title can honestly say.
    expect(parseRelease(autism, DEFAULT_VALUE_SETS, 'Anime - Non-English-translated').subs).toBe(
      'multi',
    );
    // A dub list with nothing else to say leaves the class where the title left it.
    expect(parseRelease('[Group] Show - 01 [1080p] (English, Português Dubs)').subs).toBe(
      'unknown',
    );
    // The same word outside a dub list still settles PT-BR.
    expect(parseRelease('[Group] Show - 01 [1080p] (Português)').subs).toBe('ptbr');
  });
});

describe('parseRelease — confidence', () => {
  it('stays within 0..1 and rises with more parsed fields', () => {
    const bare = parseRelease('Show');
    const rich = parseRelease('[Group] Show S01E03 [BD 1080p HEVC][PT-BR]');

    expect(bare.confidence).toBeGreaterThanOrEqual(0);
    expect(rich.confidence).toBeLessThanOrEqual(1);
    expect(rich.confidence).toBeGreaterThan(bare.confidence);
  });

  it('is capped at 1', () => {
    expect(parseRelease('[Group] Show S01E03 [BD 1080p HEVC][Dual Audio][PT-BR]').confidence).toBe(
      1,
    );
  });
});

describe('parseRelease — value sets as data (T11.1)', () => {
  const withSetValues = (id: string, values: AttributeRule[]): ScoringValueSets =>
    createScoringValueSets(
      DEFAULT_VALUE_SETS.sets.map((set) => (set.id === id ? { ...set, values } : set)),
      DEFAULT_VALUE_SETS.seederTiers,
    );

  it('reads a custom resolution rule', () => {
    const values = withSetValues('resolution', [
      { id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 },
      ...DEFAULT_VALUE_SETS.resolutions,
    ]);

    const parsed = parseRelease('[Group] Show - 01 [1440p]', values);
    expect(parsed.resolution).toBe('1440p');
    expect(parsed.attributes.resolution).toBe('1440p');
  });

  it('returns null for a resolution whose rule was removed', () => {
    const values = withSetValues(
      'resolution',
      DEFAULT_VALUE_SETS.resolutions.filter((rule) => rule.id !== '480p'),
    );

    const parsed = parseRelease('[Group] Show - 01 [480p]', values);
    expect(parsed.resolution).toBeNull();
    expect(parsed.attributes.resolution).toBeNull();
  });

  it('reads a custom subtitle rule with a glob pattern', () => {
    const values = withSetValues('subs', [
      { id: 'dub', label: 'Dub', patterns: ['*[dublado]*'], weight: 4 },
      ...DEFAULT_VALUE_SETS.subtitles,
    ]);

    const parsed = parseRelease('[Group] Show - 01 [Dublado]', values);
    expect(parsed.subs).toBe('dub');
    expect(parsed.attributes.subs).toBe('dub');
  });
});

describe('parseRelease — a criterion is a named set (T12.1)', () => {
  const audioSet: AttributeSet = {
    id: 'audio',
    label: 'Áudio',
    values: [
      { id: 'jpn', label: 'Japonês', patterns: ['/jpn|japanese/'], weight: 4 },
      { id: 'eng', label: 'Inglês', patterns: ['/eng|english/'], weight: 2 },
    ],
  };

  const withAudio = (values: AttributeSet[] = [audioSet]): ScoringValueSets =>
    createScoringValueSets([...DEFAULT_VALUE_SETS.sets, ...values], DEFAULT_VALUE_SETS.seederTiers);

  it('fills one attribute per set, in set order', () => {
    const parsed = parseRelease('[Group] Show - 01 [1080p][BD][HEVC][PT-BR]');

    expect(Object.keys(parsed.attributes)).toEqual(['subs', 'resolution', 'codec', 'source']);
    expect(parsed.attributes).toEqual({
      subs: 'ptbr',
      resolution: '1080p',
      codec: 'h265',
      source: 'BD',
    });
  });

  it('detects the id of a criterion added as a fifth set', () => {
    const values = withAudio();

    expect(parseRelease('[Group] Show - 01 [1080p][JPN]', values).attributes.audio).toBe('jpn');
    expect(parseRelease('[Group] Show - 01 [1080p][Japanese]', values).attributes.audio).toBe(
      'jpn',
    );
    expect(parseRelease('[Group] Show - 01 [1080p][English]', values).attributes.audio).toBe('eng');
  });

  it('leaves a set without a fallback at null when nothing matches', () => {
    const values = withAudio();

    const parsed = parseRelease('[Group] Show - 01 [1080p]', values);
    expect(parsed.attributes.audio).toBeNull();
    expect(parsed.attributes.subs).toBe('unknown');
    // The four aliases keep mirroring the four default sets.
    expect(parsed.resolution).toBe('1080p');
  });

  it('uses a patternless last value as the fallback of any set', () => {
    const values = withAudio([
      { ...audioSet, values: [...audioSet.values, { id: 'none', patterns: [], weight: 0 }] },
    ]);

    expect(parseRelease('[Group] Show - 01 [1080p]', values).attributes.audio).toBe('none');
  });

  it('drops the alias and the attribute of a removed set', () => {
    const values = createScoringValueSets(
      DEFAULT_VALUE_SETS.sets.filter((set) => set.id !== 'resolution'),
      DEFAULT_VALUE_SETS.seederTiers,
    );

    const parsed = parseRelease('[Group] Show - 01 [1080p]', values);
    expect(parsed.attributes.resolution).toBeUndefined();
    expect(parsed.resolution).toBeNull();
    expect(parsed.subs).toBe('unknown');
  });
});

describe('parseRelease — determinism', () => {
  it('returns the same object for the same title', () => {
    const title = '[ToonsHub] Show S01E01-02 [1080p AMZN WEB-DL HEVC][Multi-Subs]';
    expect(parseRelease(title)).toEqual(parseRelease(title));
  });

  it('handles an empty title without throwing', () => {
    expect(parseRelease('')).toMatchObject({
      resolution: null,
      source: null,
      codec: null,
      audio: [],
      group: null,
      season: null,
      episodes: [],
      subs: 'unknown',
      version: 1,
    });
  });
});

describe('parseRelease — the feed category names a raw upload (T13.5)', () => {
  it('upgrades the subtitle fallback to raw when the category says Raw', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p][x264]',
      DEFAULT_VALUE_SETS,
      'Anime - Raw',
    );

    expect(parsed.subs).toBe('raw');
    expect(parsed.attributes?.['subs']).toBe('raw');
  });

  it('keeps whatever the title already says', () => {
    expect(
      parseRelease('[Group] Show - 01 [1080p][Multi-Subs]', DEFAULT_VALUE_SETS, 'Anime - Raw').subs,
    ).toBe('multi');
    expect(
      parseRelease(
        '[Group] Show - 01 [1080p][x264]',
        DEFAULT_VALUE_SETS,
        'Anime - English-translated',
      ).subs,
    ).toBe('unknown');
  });
});

describe('parseRelease — a glued technical tag (T35.2)', () => {
  it('reads the resolution and the source out of the measured BD1080p row', () => {
    const parsed = parseRelease(
      '[DB] Sakura-sou no Pet na Kanojo | The Pet Girl of Sakurasou [Dual Audio 10bit BD1080p][HEVC-x265]',
    );

    expect(parsed.attributes.resolution).toBe('1080p');
    expect(parsed.attributes.source).toBe('BD');
  });
});

describe('a MediaInfo dump states its subtitle tracks at the end (T35.3)', () => {
  /**
   * The measured iAHD page (`https://nyaa.si/view/1280496`), 4 410 characters: `Text #1` and
   * `Text #2` sit after character 4 000, so the page only proves English once the window keeps the
   * tail. `[test]` is the only filler; the tracks are the page's own.
   */
  const dump = (() => {
    const head = [
      'General',
      'Unique ID : 12345678901234567890123456789012',
      'Complete name : The.Pet.Girl.of.Sakurasou.S01.1080p.Blu-Ray.10-Bit.Dual-Audio.DTS-HD.x265-iAHD.mkv',
      'Format : Matroska',
      'File size : 12.4 GiB',
    ].join('\n');
    const tracks = [
      'Video',
      'ID : 1',
      'Format : HEVC',
      'Format/Info : High Efficiency Video Coding',
      'Width : 1 920 pixels',
      'Height : 1 080 pixels',
      'Bit depth : 10 bits',
      'Writing library : x265',
      'Audio #1',
      'ID : 2',
      'Format : DTS',
      'Format/Info : Digital Theater Systems',
      'Language : Japanese',
      'Default : Yes',
      'Forced : No',
      'Text #1',
      'ID : 3',
      'Format : ASS',
      'Title : Signs / Songs',
      'Language : English',
      'Default : Yes',
      'Forced : No',
      'Text #2',
      'ID : 4',
      'Format : ASS',
      'Title : Dialogue',
      'Language : English',
      'Default : No',
      'Forced : No',
      'Menu',
    ].join('\n');
    const fillerLine = 'Synopsis and release notes for the measured page.';
    const gap = 4410 - head.length - tracks.length - 2;
    const filler = fillerLine.repeat(Math.ceil(gap / fillerLine.length)).slice(0, gap);
    return `${head}\n${filler}\n${tracks}`;
  })();

  const page = (text: string) => ({
    url: 'https://nyaa.si/view/1280496',
    text,
    files: [],
  });

  it('reads both English Text blocks as the eng class', () => {
    const description = parseDescriptionPage(
      'https://nyaa.si/view/1280496',
      `<div id="torrent-description">${dump}</div>`,
    )!;

    expect(descriptionSubtitleVerdict(description)).toEqual({
      subs: 'eng',
      reasons: ['page_subs:eng'],
    });
    expect(
      parseRelease(
        'The.Pet.Girl.of.Sakurasou.S01.1080p.Blu-Ray.10-Bit.Dual-Audio.DTS-HD.x265-iAHD',
        DEFAULT_VALUE_SETS,
        'Anime - English-translated',
        description,
      ).subs,
    ).toBe('eng');
  });

  it('ignores an Audio-only MediaInfo dump that names Japanese', () => {
    expect(
      descriptionSubtitleVerdict(
        page(['Audio', 'Language : Japanese', 'Default : Yes'].join('\n')),
      ),
    ).toEqual({ subs: null, reasons: [] });
  });

  it('keeps a Japanese Text block at unknown', () => {
    expect(descriptionSubtitleVerdict(page(['Text #1', 'Language : Japanese'].join('\n')))).toEqual(
      { subs: 'unknown', reasons: ['page_subs:ja'] },
    );
  });

  it('reads an English Text #1 plus a Portuguese Text #2 as ptbr', () => {
    expect(
      descriptionSubtitleVerdict(
        page(
          ['Text #1', 'Language : English', 'Text #2', 'Language : Portuguese (Brazil)'].join('\n'),
        ),
      ),
    ).toEqual({ subs: 'ptbr', reasons: ['page_subs:ptbr'] });
  });
});
