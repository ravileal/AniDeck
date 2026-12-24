import { describe, expect, it } from 'vitest';

import { makeRawRelease } from './helpers.js';

import { parseRelease } from '../src/parse.js';
import type { ParsedRelease } from '../src/parse.js';
import type { RawRelease } from '../src/port.js';
import type { ReleaseContext, ScoredRelease } from '../src/score.js';
import {
  compareScoredReleases,
  continuesSeason,
  isForeignSeason,
  scoreRelease,
  scoreWithContext,
} from '../src/score.js';
import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '../src/profile.js';
import type { SeriesScoreProfile } from '../src/profile.js';
import {
  DEFAULT_VALUE_SETS,
  createScoringValueSets,
  type AttributeSet,
  type ScoringValueSets,
} from '../src/values.js';

function score(title: string, profile = DEFAULT_SCORE_PROFILE, size = 0): ScoredRelease {
  return scoreRelease(parseRelease(title), makeRawRelease({ title, size }), profile);
}

function scoreIn(
  title: string,
  context: ReleaseContext,
  profile = DEFAULT_SCORE_PROFILE,
  size = 0,
): ScoredRelease {
  return scoreRelease(parseRelease(title), makeRawRelease({ title, size }), profile, context);
}

function scoreRaw(
  title: string,
  raw: Partial<RawRelease>,
  profile = DEFAULT_SCORE_PROFILE,
): ScoredRelease {
  return scoreRelease(parseRelease(title), makeRawRelease({ title, ...raw }), profile);
}

describe('scoreRelease — subtitle weights', () => {
  it('accepts a PT-BR release and adds 46', () => {
    const result = score('[Group] Show - 01 [1080p][WEB-DL][x264][PT-BR]');

    expect(result.verdict).toBe('accepted');
    expect(result.rejectedReason).toBeNull();
    expect(result.reasons).toContain('subs:ptbr');
    expect(result.reasons).not.toContain('no_ptbr_signal');
    expect(result.score).toBe(46 + 10 + 5 + 3);
  });

  it('accepts multi-subs on the top tier, still ranked below PT-BR', () => {
    const multi = score('[Group] Show - 01 [1080p][Multi-Subs]');
    const ptbr = score('[Group] Show - 01 [1080p][PT-BR]');

    expect(multi.verdict).toBe('accepted');
    expect(multi.rejectedReason).toBeNull();
    expect(multi.reasons).toContain('no_ptbr_signal');
    expect(multi.reasons).toContain('subs:multi');
    expect(multi.score).toBe(26 + 10);
    expect(multi.score).toBeLessThan(ptbr.score);
  });

  it('ranks a live PT-BR single-episode release above a higher-seeder multi of the same episode (D3, S01 measured pair)', () => {
    // Measured pair from the coverage run (S01 S1E1): WF PT-BR 1080p H.264 WEB, 22 seeders
    // scored 80 and lost to Judas multi 1080p H.265, 102 seeders, at 84 — the 4-point
    // ptbr/multi gap was overturned by the seeder tier (+22 vs +12), season match (+3) and
    // codec (+6 vs +3). The widened gap must flip exactly this pair.
    const ptbrTitle =
      "[WF] Kanojo no Tomodachi - 01 [1080p ADN WEB-DL AAC H.264][UNCENSORED]PT-BR] (My Girlfriend's Friend)";
    const multiTitle =
      "[Judas] Kanojo no Tomodachi (My Girlfriend's Friend) [Uncensored] - S01E01 [1080p][HEVC x265 10bit][Multi-Subs] (Weekly)";
    const context = { season: 1, episode: 1 };
    const ptbr = scoreRelease(
      parseRelease(ptbrTitle),
      makeRawRelease({ title: ptbrTitle, seeders: 22, category: 'Anime - Non-English-translated' }),
      DEFAULT_SCORE_PROFILE,
      context,
    );
    const multi = scoreRelease(
      parseRelease(multiTitle),
      makeRawRelease({ title: multiTitle, seeders: 102, category: 'Anime - English-translated' }),
      DEFAULT_SCORE_PROFILE,
      context,
    );

    expect(ptbr.verdict).toBe('accepted');
    expect(multi.verdict).toBe('accepted');
    expect(ptbr.score).toBeGreaterThan(multi.score);
  });

  it('never lets the seeder tiers alone overturn PT-BR over multi (gap exceeds the 22-vs-4 spread)', () => {
    const ptbr = scoreRaw('[Group] Show - 01 [1080p][PT-BR]', { seeders: 1 });
    const multi = scoreRaw('[Group] Show - 01 [1080p][Multi-Subs]', { seeders: 100 });

    expect(ptbr.score).toBeGreaterThan(multi.score);
  });

  it('scores an unknown subtitle signal 0 and an English track 6', () => {
    expect(score('[Group] Show - 01 [1080p]').score).toBe(10);
    expect(score('[Group] Show - 01 [1080p][Eng Sub]').score).toBe(10 + 6);
  });

  it('prices the measured MediaInfo page as eng: the eight-point hole is a number (T35.3)', () => {
    const title = 'The.Pet.Girl.of.Sakurasou.S01.1080p.Blu-Ray.10-Bit.Dual-Audio.DTS-HD.x265-iAHD';
    const page = {
      url: 'https://nyaa.si/view/1280496',
      text: [
        'Video',
        'Language : Japanese',
        'Text #1',
        'Title : Signs / Songs',
        'Language : English',
        'Text #2',
        'Title : Dialogue',
        'Language : English',
      ].join('\n'),
      files: [],
    };
    // The same row, the same raw release: only the class the page states differs.
    const raw = makeRawRelease({
      title,
      seeders: 0,
      category: 'Anime - English-translated',
    });
    const unknown = scoreRelease(parseRelease(title), raw);
    const english = scoreRelease(
      parseRelease(title, DEFAULT_VALUE_SETS, 'Anime - English-translated', page),
      raw,
    );

    expect(unknown.reasons).toContain('subs:unknown');
    expect(unknown.score).toBe(24);
    expect(english.reasons).toContain('subs:eng');
    expect(english.reasons).toContain('category:english');
    expect(english.score).toBe(32);
    expect(english.score - unknown.score).toBe(8);

    // The measured acceptance row: 14 seeders (+12) moves the stored release 36 → 44.
    const at14 = makeRawRelease({
      title,
      seeders: 14,
      category: 'Anime - English-translated',
    });
    expect(scoreRelease(parseRelease(title), at14).score).toBe(36);
    expect(
      scoreRelease(
        parseRelease(title, DEFAULT_VALUE_SETS, 'Anime - English-translated', page),
        at14,
      ).score,
    ).toBe(44);
  });

  it('accepts a CR release (CR alone is eng, F2) with the no_ptbr_signal flag', () => {
    const result = score('[Group] Show - 01 [1080p][CR]');

    expect(result.verdict).toBe('accepted');
    expect(result.reasons).toContain('subs:eng');
    expect(result.reasons).toContain('no_ptbr_signal');
    // 1080p +10, eng +6, and the CR token also implies source WEB +5.
    expect(result.score).toBe(10 + 6 + 5);
  });

  it('keeps an English-only release accepted and sorted below the PT-BR one (T13.2)', () => {
    const english = score('[Group] Show - 01 [1080p][English Sub]');
    const ptbr = score('[Group] Show - 01 [1080p][PT-BR]');

    expect(english.verdict).toBe('accepted');
    expect(english.rejectedReason).toBeNull();
    expect(english.reasons).toContain('no_ptbr_signal');
    expect(english.score).toBe(10 + 6);
    expect(english.score).toBeLessThan(ptbr.score);
    expect(compareScoredReleases(english, ptbr)).toBeGreaterThan(0);
    expect(compareScoredReleases(ptbr, english)).toBeLessThan(0);
  });

  it('accepts a non-PT-BR release once preferPtbr is off', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { preferPtbr: false });
    expect(score('[Group] Show - 01 [1080p][Multi-Subs]', profile).verdict).toBe('accepted');
  });

  it('still flags no_ptbr_signal when preferPtbr is off', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { preferPtbr: false });
    expect(score('[Group] Show - 01 [1080p]', profile).reasons).toContain('no_ptbr_signal');
  });
});

describe('scoreRelease — resolution, codec and source weights', () => {
  it.each([
    ['[Group] Show - 01 [2160p][PT-BR]', 12],
    ['[Group] Show - 01 [1080p][PT-BR]', 10],
    ['[Group] Show - 01 [720p][PT-BR]', 5],
    ['[Group] Show - 01 [480p][PT-BR]', -5],
    ['[Group] Show - 01 [PT-BR]', 0],
  ])('resolution weight for %s is %s', (title, weight) => {
    expect(score(title).score).toBe(46 + weight);
  });

  it.each([
    ['[Group] Show - 01 [PT-BR][AV1]', 6],
    ['[Group] Show - 01 [PT-BR][HEVC]', 6],
    ['[Group] Show - 01 [PT-BR][x264]', 3],
    ['[Group] Show - 01 [PT-BR]', 0],
  ])('codec weight for %s is %s', (title, weight) => {
    expect(score(title).score).toBe(46 + weight);
  });

  it.each([
    ['[Group] Show - 01 [PT-BR][BD]', 8],
    ['[Group] Show - 01 [PT-BR][WEB-DL]', 5],
    ['[Group] Show - 01 [PT-BR][HDTV]', 2],
    ['[Group] Show - 01 [PT-BR][DVD]', 0],
    ['[Group] Show - 01 [PT-BR]', 0],
  ])('source weight for %s is %s', (title, weight) => {
    expect(score(title).score).toBe(46 + weight);
  });

  it('reports the parsed signals as reasons', () => {
    const result = score('[Group] Show - 01 [1080p][BD][HEVC][PT-BR]');

    expect(result.reasons).toEqual(['subs:ptbr', 'resolution:1080p', 'codec:h265', 'source:BD']);
  });

  it('prices the measured pair 18 points apart (T35.2)', () => {
    const separated = scoreRaw(
      '[smol] The Pet Girl of Sakurasou (Season 1) (BD 1080p HEVC Opus) [Dual Audio] | Sakurasou no Pet na Kanojo',
      { seeders: 0 },
    );
    // The measured row without its glued tag: the codec is the only signal left, so 6 is the
    // pre-fix price the hole was measured from (10 resolution + 8 source).
    const codecOnly = scoreRaw(
      '[DB] Sakura-sou no Pet na Kanojo | The Pet Girl of Sakurasou [Dual Audio 10bit][HEVC-x265]',
      { seeders: 0 },
    );
    const glued = scoreRaw(
      '[DB] Sakura-sou no Pet na Kanojo | The Pet Girl of Sakurasou [Dual Audio 10bit BD1080p][HEVC-x265]',
      { seeders: 0 },
    );

    expect(separated.score).toBe(24);
    expect(codecOnly.score).toBe(6);
    expect(separated.score - codecOnly.score).toBe(18);
    // Both criteria of the glued word are recovered, so the measured row reaches the same 24.
    expect(glued.score).toBe(24);
  });
});

describe('scoreRelease — profile terms', () => {
  it('rejects on a rejected term, whatever the score', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { rejected: ['CamRip'] });
    const result = score('[Group] Show - 01 [1080p][PT-BR] CAMRIP', profile);

    expect(result.verdict).toBe('rejected');
    expect(result.rejectedReason).toBe('rejected_term:CamRip');
    expect(result.reasons[0]).toBe('rejected_term:CamRip');
    expect(result.reasons).toContain('subs:ptbr');
  });

  it('matches rejected terms as case-insensitive substrings of the raw title', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { rejected: ['watermark'] });
    expect(score('[Group] Show - 01 WATERMARKED [PT-BR]', profile).verdict).toBe('rejected');
  });

  it('rejects a release missing a required term', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { required: ['Dual Audio'] });
    const missing = score('[Group] Show - 01 [1080p][PT-BR]', profile);
    const present = score('[Group] Show - 01 [1080p][Dual Audio][PT-BR]', profile);

    expect(missing.verdict).toBe('rejected');
    expect(missing.rejectedReason).toBe('missing_required:Dual Audio');
    expect(missing.reasons[0]).toBe('missing_required:Dual Audio');
    expect(present.verdict).toBe('accepted');
  });

  it('lets a rejected term beat a missing required term', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      required: ['Dual Audio'],
      rejected: ['camrip'],
    });

    expect(score('[Group] Show CAMRIP [PT-BR]', profile).rejectedReason).toBe(
      'rejected_term:camrip',
    );
  });

  it('adds the group bonus for a preferred group, case-insensitively', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      preferredGroups: ['SubsPlease'],
    });
    const result = score('[subsplease] Show - 01 [1080p][PT-BR]', profile);

    expect(result.reasons).toContain('preferred_group:SubsPlease');
    expect(result.score).toBe(46 + 10 + 20);
  });

  it('ignores a group that is not preferred', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      preferredGroups: ['SubsPlease'],
    });
    expect(score('[Other] Show - 01 [1080p][PT-BR]', profile).score).toBe(46 + 10);
  });

  it('adds 8 per preferred term found in the title', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      preferred: ['Dual Audio', 'FLAC'],
    });
    const result = score('[Group] Show - 01 [PT-BR][Dual Audio][FLAC]', profile);

    expect(result.score).toBe(46 + 8 + 8);
    expect(result.reasons).toContain('preferred_term:Dual Audio');
    expect(result.reasons).toContain('preferred_term:FLAC');
  });
});

describe('scoreRelease — size ceiling', () => {
  const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { maxSizeGb: 2 });
  const twoGib = 2 * 1024 ** 3;

  it('adds the bonus when the release fits', () => {
    const result = score('[Group] Show - 01 [1080p][PT-BR]', profile, twoGib);
    expect(result.reasons).toContain('size_within_limit');
    expect(result.score).toBe(46 + 10 + 5);
  });

  it('penalises a release above the ceiling without rejecting it', () => {
    const result = score('[Group] Show - 01 [1080p][PT-BR]', profile, twoGib + 1);

    expect(result.verdict).toBe('accepted');
    expect(result.reasons).toContain('size_over_limit');
    expect(result.score).toBe(46 + 10 - 20);
  });

  it('skips the size rules when the feed reported no size', () => {
    const result = score('[Group] Show - 01 [1080p][PT-BR]', profile, 0);
    expect(result.reasons).not.toContain('size_within_limit');
    expect(result.reasons).not.toContain('size_over_limit');
  });

  it('skips the size rules when the profile has no ceiling', () => {
    const result = score('[Group] Show - 01 [1080p][PT-BR]', DEFAULT_SCORE_PROFILE, 99 * 1024 ** 3);
    expect(result.reasons).not.toContain('size_over_limit');
  });
});

describe('scoreRelease — verdicts', () => {
  it('marks a negative score unsure even without preferPtbr', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { preferPtbr: false });
    const result = score('[Group] Show - 01 [480p]', profile);

    expect(result.score).toBe(-5);
    expect(result.verdict).toBe('unsure');
  });

  it('is deterministic', () => {
    const title = '[Group] Show - 01 [2160p][BD][AV1][PT-BR][Dual Audio]';
    expect(score(title)).toEqual(score(title));
  });
});

describe('scoreRelease — the total above zero is the only gate (T13.8)', () => {
  /** The shipped subs set with `raw` re-priced, so the number — not a flag — decides. */
  const withRawWeight = (weight: number): SeriesScoreProfile =>
    mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: {
        sets: DEFAULT_VALUE_SETS.sets.map((set) =>
          set.id === 'subs'
            ? {
                ...set,
                values: set.values.map((rule) => (rule.id === 'raw' ? { ...rule, weight } : rule)),
              }
            : set,
        ),
      },
      // The saved profile carries the number in `weights`; the screen writes it there.
      weights: { subsRaw: weight },
    });

  it('keeps a raw release under zero and unsure, whatever the rest of the title is worth', () => {
    const result = scoreRaw('[Group] Show - 01 [2160p][BD][AV1][Raw]', { seeders: 999 });

    // -100 for `raw` against the best case of the other criteria: the bonuses do not reach it.
    expect(result.reasons).toContain('subs:raw');
    expect(result.score).toBeLessThan(0);
    expect(result.verdict).toBe('unsure');
    expect(result.rejectedReason).toBeNull();
  });

  it('is the number that keeps it out: the same row at 0 leaves the release accepted', () => {
    const result = score('[Group] Show - 01 [1080p][Raw]', withRawWeight(0));

    expect(result.verdict).toBe('accepted');
    expect(result.score).toBe(10);
  });

  it('treats a release worth exactly zero as not downloadable', () => {
    const result = score('[Group] Show - 01');

    expect(result.score).toBe(0);
    expect(result.verdict).toBe('unsure');
    expect(result.rejectedReason).toBeNull();
  });

  it('leaves the `unknown` fallback grabbable: "the title does not say" is not "has no subs"', () => {
    const result = score('[Group] Show - 01 [1080p][WEB-DL][x264]');

    expect(result.reasons).toContain('subs:unknown');
    expect(result.verdict).toBe('accepted');
    expect(result.rejectedReason).toBeNull();
  });

  it('reads a raw feed category through the same subs row, where the title says nothing', () => {
    const title = '[Group] Show - 01 [1080p][x264]';
    const raw = makeRawRelease({ title, category: 'Anime - Raw' });
    const result = scoreRelease(parseRelease(title, DEFAULT_VALUE_SETS, raw.category), raw);

    expect(result.reasons).toContain('subs:raw');
    expect(result.verdict).toBe('unsure');
    expect(result.rejectedReason).toBeNull();
  });

  it('loses to a title rejected by a `rejected` term, which keeps its own reason', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { rejected: ['watermark'] });
    const result = score('[Group] Show - 01 [1080p][Raw][Watermark]', profile);

    expect(result.verdict).toBe('rejected');
    expect(result.rejectedReason).toBe('rejected_term:watermark');
  });
});

describe('scoreRelease — tracker signals', () => {
  it.each([
    [50, 22],
    [999, 22],
    [10, 12],
    [49, 12],
    [1, 4],
    [9, 4],
    [0, 0],
  ])('adds %s seeders as %s', (seeders, weight) => {
    const result = scoreRaw('[Group] Show - 01 [1080p][PT-BR]', { seeders });

    expect(result.score).toBe(46 + 10 + weight);
    if (weight === 0) expect(result.reasons).not.toContain('seeders:0');
    else expect(result.reasons).toContain(`seeders:${seeders}`);
  });

  it('ignores a missing seeder count', () => {
    const result = scoreRaw('[Group] Show - 01 [1080p][PT-BR]', { seeders: null });

    expect(result.score).toBe(46 + 10);
    expect(result.reasons.some((reason) => reason.startsWith('seeders:'))).toBe(false);
  });

  it('adds 5 for a trusted release', () => {
    const result = scoreRaw('[Group] Show - 01 [1080p][PT-BR]', { trusted: true });

    expect(result.score).toBe(46 + 10 + 5);
    expect(result.reasons).toContain('trusted');
  });

  it('adds 2 when the category says English-translated and the title says eng', () => {
    const result = scoreRaw('[Group] Show - 01 [1080p][Eng Sub]', {
      category: 'Anime - English-translated',
    });

    expect(result.score).toBe(10 + 6 + 2);
    expect(result.reasons).toContain('category:english');
  });

  it('adds 3 when the category says Non-English-translated and the title says ptbr', () => {
    const result = scoreRaw('[Group] Show - 01 [1080p][PT-BR]', {
      category: 'Anime - Non-English-translated',
    });

    expect(result.score).toBe(46 + 10 + 3);
    expect(result.reasons).toContain('category:non_english');
  });

  it('does not reward a category that contradicts the title', () => {
    const ptbrInEnglishCategory = scoreRaw('[Group] Show - 01 [1080p][PT-BR]', {
      category: 'Anime - English-translated',
    });
    const engInNonEnglishCategory = scoreRaw('[Group] Show - 01 [1080p][Eng Sub]', {
      category: 'Anime - Non-English-translated',
    });

    expect(ptbrInEnglishCategory.reasons).not.toContain('category:english');
    expect(ptbrInEnglishCategory.reasons).not.toContain('category:non_english');
    expect(engInNonEnglishCategory.reasons).not.toContain('category:english');
    expect(engInNonEnglishCategory.reasons).not.toContain('category:non_english');
  });

  it('ignores a category with no translation label', () => {
    const result = scoreRaw('[Group] Show - 01 [1080p][PT-BR]', { category: 'Anime' });

    expect(result.score).toBe(46 + 10);
    expect(result.reasons).not.toContain('category:non_english');
  });
});

describe('scoreRelease — title gate', () => {
  const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['Shingeki no Kyojin'] });

  it('rejects a release whose title matches no alias', () => {
    const result = scoreRaw('[Group] Bleach - 01 [1080p][PT-BR]', {}, profile);

    expect(result.verdict).toBe('rejected');
    expect(result.rejectedReason).toBe('title_mismatch');
    expect(result.reasons[0]).toBe('title_mismatch');
    expect(result.reasons).toContain('subs:ptbr');
  });

  it('rejects even when every other signal is positive', () => {
    const result = scoreRaw(
      '[Group] Bleach - 01 [2160p][BD][AV1][PT-BR]',
      { seeders: 500, trusted: true },
      profile,
    );

    expect(result.score).toBeGreaterThan(0);
    expect(result.verdict).toBe('rejected');
  });

  it('adds the title weight and the alias as a reason after subs', () => {
    const result = scoreRaw('[Group] Shingeki no Kyojin - 01 [1080p][PT-BR]', {}, profile);

    expect(result.verdict).toBe('accepted');
    expect(result.rejectedReason).toBeNull();
    expect(result.reasons.slice(0, 3)).toEqual([
      'subs:ptbr',
      'title_match:Shingeki no Kyojin',
      'resolution:1080p',
    ]);
    expect(result.score).toBe(46 + 9 + 10);
  });

  it('rounds the title weight from the 0.75 token-sequence score', () => {
    const tokenProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      aliases: ['Shingeki Kyojin'],
    });
    const result = scoreRaw('Shingeki no Kyojin Final Season - 01 [PT-BR]', {}, tokenProfile);

    expect(result.reasons).toContain('title_match:Shingeki Kyojin');
    expect(result.score).toBe(46 + 8);
  });

  it('matches a glob and a regex alias', () => {
    const globProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['shingeki*kyojin*'] });
    const regexProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['/(aot|snk)/i'] });

    expect(scoreRaw('Shingeki no Kyojin - 01 [PT-BR]', {}, globProfile).verdict).toBe('accepted');
    expect(scoreRaw('SnK - 01 [PT-BR]', {}, regexProfile).verdict).toBe('accepted');
    expect(scoreRaw('Bleach - 01 [PT-BR]', {}, globProfile).rejectedReason).toBe('title_mismatch');
  });

  it('never rejects on the title when the alias list is empty', () => {
    const result = scoreRaw('[Group] Totally Unrelated Show - 01 [1080p][PT-BR]', {});

    expect(DEFAULT_SCORE_PROFILE.aliases).toEqual([]);
    expect(result.verdict).toBe('accepted');
    expect(result.rejectedReason).toBeNull();
    expect(result.reasons.some((reason) => reason.startsWith('title_match:'))).toBe(false);
  });

  it('rejects the impostor but not the real upload of a one-word alias (T18.1)', () => {
    const monsterProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['Monster'] });

    const impostor = scoreRaw(
      'S-Rank Monster no "Behemoth" dakedo, Neko to Machigawarete Elf Musume no Ringo… [1080p][PT-BR]',
      {},
      monsterProfile,
    );
    const real = scoreRaw(
      'Monster (2004) 01 ~ 74 + Extra [1080p Remastered HEVC DD2.0]',
      {},
      monsterProfile,
    );

    expect(impostor.verdict).toBe('rejected');
    expect(impostor.rejectedReason).toBe('title_mismatch');
    expect(real.rejectedReason).not.toBe('title_mismatch');
  });
});

describe('scoreRelease — episode context (T9.6)', () => {
  const EPISODE_ONE: ReleaseContext = { season: 1, episode: 1 };

  it('adds 8 to the exact episode and leaves a film without the bonus', () => {
    const episode = scoreIn('[Group] Show - 01 [1080p][PT-BR]', EPISODE_ONE);
    const film = scoreIn('[Group] Show Kanketsu-hen - The Last Attack [1080p][PT-BR]', EPISODE_ONE);

    expect(episode.reasons).toContain('episode:match');
    expect(episode.score).toBe(46 + 10 + 8);
    expect(film.reasons).not.toContain('episode:match');
    expect(film.score).toBe(46 + 10);
    expect(episode.score).toBeGreaterThan(film.score);
    expect([film, episode].sort(compareScoredReleases).map((row) => row.score)).toEqual([
      episode.score,
      film.score,
    ]);
  });

  it('ranks an episode-1 release above the measured movie row', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      aliases: ['Shingeki no Kyojin'],
    });
    const episode = scoreIn('[Group] Shingeki no Kyojin - 01 [1080p][PT-BR]', EPISODE_ONE, profile);
    const movie = scoreIn(
      '[Group] Shingeki no Kyojin Kanketsu-hen - The Last Attack [1080p][PT-BR]',
      EPISODE_ONE,
      profile,
    );

    expect(movie.reasons).not.toContain('episode:match');
    expect(compareScoredReleases(episode, movie)).toBeLessThan(0);
  });

  it('prices a season pack exactly like the same release without episode context (T16.0)', () => {
    const title = '[Group] Show S01 Complete [1080p][PT-BR]';
    const without = score(title);
    const pack = scoreIn(title, { episode: 1 });

    // The pack rule is gone: being a pack costs nothing, so the row keeps the plain score.
    expect(pack.reasons).not.toContain('episode:pack');
    expect(pack.reasons).not.toContain('episode:match');
    expect(pack.score).toBe(without.score);
    expect(pack.verdict).toBe('accepted');
    expect(pack.rejectedReason).toBeNull();
  });

  it('prices a batch that names the requested episode by the match alone', () => {
    const batch = scoreIn('[Group] Show Batch 01-13 [1080p][PT-BR]', { episode: 1 });

    expect(batch.reasons).toContain('episode:match');
    expect(batch.reasons).not.toContain('episode:pack');
    expect(batch.score).toBe(46 + 10 + 8);
  });

  it('keeps a season-1 pack above a season-2 pack', () => {
    const seasonOne = scoreIn('[Group] Show S01 Complete [1080p][PT-BR]', EPISODE_ONE);
    const seasonTwo = scoreIn('[Group] Show S02 Complete [1080p][PT-BR]', EPISODE_ONE);

    expect(seasonOne.reasons).toContain('season:match');
    expect(seasonTwo.reasons).toContain('season_mismatch');
    expect(seasonOne.score).toBe(46 + 10 + 3);
    expect(seasonTwo.score).toBe(46 + 10 - 10);
    expect(compareScoredReleases(seasonOne, seasonTwo)).toBeLessThan(0);
  });

  it('rejects a release that names another episode', () => {
    const other = scoreIn('[Group] Show S01E05 [1080p][PT-BR]', EPISODE_ONE);

    expect(other.verdict).toBe('rejected');
    expect(other.rejectedReason).toBe('episode_mismatch');
    expect(other.reasons[0]).toBe('episode_mismatch');
    expect(other.reasons).toContain('season:match');
    expect(other.reasons).not.toContain('episode:match');
    expect(other.score).toBe(46 + 10 + 3);
  });

  it('penalises a season mismatch by 10', () => {
    const seasonTwo = scoreIn('[Group] Show S02E01 [1080p][PT-BR]', EPISODE_ONE);

    expect(seasonTwo.reasons).toContain('season_mismatch');
    expect(seasonTwo.reasons).not.toContain('season:match');
    expect(seasonTwo.score).toBe(46 + 10 + 8 - 10);
    expect(seasonTwo.verdict).toBe('accepted');
  });

  it('keeps the pre-T9.6 output when no context is given', () => {
    const title = '[Group] Show - 01 [1080p][BD][HEVC][PT-BR]';
    const expected: ScoredRelease = {
      score: 46 + 10 + 6 + 8,
      verdict: 'accepted',
      rejectedReason: null,
      reasons: ['subs:ptbr', 'resolution:1080p', 'codec:h265', 'source:BD'],
    };

    expect(score(title)).toEqual(expected);
    expect(scoreIn(title, {})).toEqual(expected);
  });

  it('orders reasons as subs, episode/season, then the existing signals', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      aliases: ['Shingeki no Kyojin'],
    });
    const result = scoreIn(
      '[Group] Shingeki no Kyojin S01E01 [1080p][PT-BR]',
      EPISODE_ONE,
      profile,
    );

    expect(result.reasons.slice(0, 4)).toEqual([
      'subs:ptbr',
      'episode:match',
      'season:match',
      'title_match:Shingeki no Kyojin',
    ]);
  });
});

describe('scoreRelease — episode-context verdicts (T9.8, packs unblocked by T9.19)', () => {
  const EPISODE_ONE: ReleaseContext = { season: 1, episode: 1 };
  const SEASON_PACK = '[WF] Shingeki no Kyojin (COMPLETO) S1 [1080p][BD][PT-BR]';
  const COMPLETE_SERIES = '[Group] Show S1-S4 Complete Series [1080p][PT-BR]';
  const MOVIE =
    '[Erai-raws] Shingeki no Kyojin Kanketsu-hen - The Last Attack - Movie [1080p][Multi-Sub]';
  /** The measured PT-BR row of series 1 (`releases.id=5`): no episode, no season in the title. */
  const UNNUMBERED_PTBR = '[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Naru';
  /** The dual-audio pack the tracker used to take on the seeders tiebreak (`releases.id=82`). */
  const DUAL_AUDIO_PACK =
    '[MiraiAnime] Bloom Into You | Yagate Kimi ni Naru [Season 1] [BD 1080p x265 HEVC AAC] [Dual-Audio]';

  it('accepts a season pack for an episode request at its full price (T16.0)', () => {
    const pack = scoreIn(SEASON_PACK, EPISODE_ONE);

    expect(pack.verdict).toBe('accepted');
    expect(pack.rejectedReason).toBeNull();
    expect(pack.reasons).not.toContain('episode:pack');
    expect(pack.reasons).not.toContain('episode_pack');
    expect(pack.score).toBe(67);
    // Only the season in context moves the number: a pack is not charged for covering episodes.
    expect(pack.score).toBe(score(SEASON_PACK).score + 3);
  });

  it('accepts a complete-series batch for an episode request at its full price', () => {
    const batch = scoreIn(COMPLETE_SERIES, { episode: 1 });

    expect(batch.verdict).toBe('accepted');
    expect(batch.rejectedReason).toBeNull();
    expect(batch.reasons).not.toContain('episode:pack');
    expect(batch.score).toBe(score(COMPLETE_SERIES).score);
  });

  it('marks a movie with no episode number unsure instead of a candidate', () => {
    const movie = scoreIn(MOVIE, EPISODE_ONE);

    expect(movie.verdict).toBe('unsure');
    expect(movie.rejectedReason).toBe('episode_missing');
    expect(movie.reasons[0]).toBe('episode_missing');
    expect(movie.score).toBe(36);
  });

  it('accepts an unnumbered PT-BR pack and ranks it above the dual-audio packs (T9.8 defect)', () => {
    // The measured rows of series 1: the PT-BR release has no episode and no season in its title,
    // so before T9.8 it was `episode_missing` and invisible; the three dual-audio packs tied at 48.
    const context = { season: 1, episode: 1 };
    const pack = scoreRelease(
      parseRelease(UNNUMBERED_PTBR),
      makeRawRelease({
        title: UNNUMBERED_PTBR,
        seeders: 1,
        category: 'Anime - Non-English-translated',
      }),
      DEFAULT_SCORE_PROFILE,
      context,
    );
    const dualAudio = scoreRelease(
      parseRelease(DUAL_AUDIO_PACK),
      makeRawRelease({
        title: DUAL_AUDIO_PACK,
        seeders: 36,
        category: 'Anime - English-translated',
      }),
      DEFAULT_SCORE_PROFILE,
      context,
    );

    expect(pack.verdict).toBe('accepted');
    expect(pack.rejectedReason).toBeNull();
    expect(pack.reasons).not.toContain('episode_missing');
    expect(dualAudio.verdict).toBe('accepted');
    // Points alone decide: the PT-BR row wins with one seeder against thirty-six, no pack fee.
    expect(pack.score).toBeGreaterThan(dualAudio.score);
  });

  it('keeps the requested episode accepted', () => {
    const episode = scoreIn('[Group] Show S01E01 [1080p][PT-BR]', EPISODE_ONE);

    expect(episode.verdict).toBe('accepted');
    expect(episode.rejectedReason).toBeNull();
    expect(episode.reasons[0]).toBe('subs:ptbr');
    expect(episode.reasons).toContain('episode:match');
  });

  it('leaves a pack accepted when no episode was requested', () => {
    const pack = score(SEASON_PACK);

    expect(pack.verdict).toBe('accepted');
    expect(pack.rejectedReason).toBeNull();
    expect(pack.reasons).not.toContain('episode:pack');
    expect(pack.score).toBe(64);
  });

  it('still rejects a different episode with episode_mismatch', () => {
    const other = scoreIn('[Group] Show S01E05 [1080p][PT-BR]', EPISODE_ONE);

    expect(other.verdict).toBe('rejected');
    expect(other.rejectedReason).toBe('episode_mismatch');
    expect(other.reasons[0]).toBe('episode_mismatch');
    expect(other.reasons).not.toContain('episode_pack');
  });
});

describe('scoreRelease — configurable weights (T9.11)', () => {
  it('scores a profile without `weights` exactly as the defaults do', () => {
    const legacy = { ...DEFAULT_SCORE_PROFILE } as Partial<SeriesScoreProfile>;
    delete legacy.weights;
    const title = '[Group] Show - 01 [1080p][WEB-DL][x264][PT-BR]';

    expect(
      scoreRelease(parseRelease(title), makeRawRelease({ title }), legacy as SeriesScoreProfile),
    ).toEqual(score(title));
  });

  it('changes exactly the edited signal, leaving every other reason untouched', () => {
    const title = '[Group] Show - 01 [1080p][Eng Sub]';
    const base = score(title);
    const tweaked = score(
      title,
      mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { subsEng: 16 } }),
    );

    expect(tweaked.score).toBe(base.score + 10);
    expect(tweaked.reasons).toEqual(base.reasons);
    expect(tweaked.verdict).toBe(base.verdict);
  });

  it('reads the seeder, resolution, codec, source and context weights from the profile', () => {
    const title = '[Group] Show S01E01 [1080p][WEB-DL][x264]';
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      weights: {
        res1080p: 40,
        codecH264: 30,
        sourceWeb: 20,
        seeders10: 10,
        episodeMatch: 50,
        seasonMatch: 25,
      },
    });
    const result = scoreRelease(
      parseRelease(title),
      makeRawRelease({ title, seeders: 10 }),
      profile,
      { season: 1, episode: 1 },
    );

    expect(result.reasons).toContain('episode:match');
    expect(result.reasons).toContain('season:match');
    expect(result.score).toBe(40 + 30 + 20 + 10 + 50 + 25);
  });
});

describe('scoreRelease — criteria as named sets (T12.1)', () => {
  const withSets = (sets: AttributeSet[]): ScoringValueSets =>
    createScoringValueSets(sets, DEFAULT_VALUE_SETS.seederTiers);

  const audioSet = (weight: number): AttributeSet => ({
    id: 'audio',
    label: 'Áudio',
    values: [
      { id: 'jpn', label: 'Japonês', patterns: ['/jpn|japanese/'], weight },
      { id: 'eng', label: 'Inglês', patterns: ['/eng|english/'], weight: 0 },
    ],
  });

  const withAudio = (weight: number): SeriesScoreProfile =>
    mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: { sets: withSets([...DEFAULT_VALUE_SETS.sets, audioSet(weight)]).sets },
    });

  it('changes exactly the edited contribution of a custom set', () => {
    const title = '[Group] Show - 01 [1080p][PT-BR][JPN]';
    const base = score(title);
    const profile = withAudio(7);
    const result = scoreRelease(
      parseRelease(title, profile.values),
      makeRawRelease({ title }),
      profile,
    );

    expect(result.score).toBe(base.score + 7);
    expect(result.reasons).toContain('audio:jpn');
    expect(result.reasons.filter((reason) => !reason.startsWith('audio:'))).toEqual(base.reasons);
  });

  it('adds nothing and pushes no reason when a set matches no value', () => {
    const title = '[Group] Show - 01 [1080p][PT-BR]';
    const base = score(title);
    const profile = withAudio(7);
    const parsed = parseRelease(title, profile.values);

    expect(parsed.attributes.audio).toBeNull();

    const result = scoreRelease(parsed, makeRawRelease({ title }), profile);
    expect(result.score).toBe(base.score);
    expect(result.reasons).toEqual(base.reasons);
    expect(result.reasons.some((reason) => reason.startsWith('audio:'))).toBe(false);
  });

  it('pushes the reasons of the sets in set order', () => {
    const title = '[Group] Show - 01 [1080p][BD][HEVC][PT-BR][JPN]';
    const profile = withAudio(7);
    const result = scoreRelease(
      parseRelease(title, profile.values),
      makeRawRelease({ title }),
      profile,
    );

    expect(result.reasons).toEqual([
      'subs:ptbr',
      'resolution:1080p',
      'codec:h265',
      'source:BD',
      'audio:jpn',
    ]);
    expect(result.score).toBe(46 + 10 + 6 + 8 + 7);
  });

  it('changes exactly the edited value weight', () => {
    const title = '[Group] Show - 01 [1080p][PT-BR]';
    const base = score(title);
    const tweaked = score(
      title,
      mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { res1080p: 40 } }),
    );

    expect(tweaked.score).toBe(base.score + 30);
    expect(tweaked.reasons).toEqual(base.reasons);
    expect(tweaked.verdict).toBe(base.verdict);
  });

  it('scores 0 for a value id missing from the active set and does not throw', () => {
    const title = '[Group] Show - 01 [1080p][PT-BR]';
    const parsed = parseRelease(title);
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: {
        sets: DEFAULT_VALUE_SETS.sets.map((set) =>
          set.id === 'resolution'
            ? { ...set, values: set.values.filter((rule) => rule.id !== '1080p') }
            : set,
        ),
      },
    });

    const result = scoreRelease(parsed, makeRawRelease({ title }), profile);

    expect(parsed.resolution).toBe('1080p');
    expect(result.score).toBe(46);
    expect(result.reasons).toContain('resolution:1080p');
  });

  it('reads the seeder points from the configured tier list, first tier wins', () => {
    const title = '[Group] Show - 01 [1080p][PT-BR]';
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: {
        seederTiers: [
          { minSeeders: 100, weight: 12 },
          { minSeeders: 5, weight: 4 },
        ],
      },
    });

    const high = scoreRaw(title, { seeders: 120 }, profile);
    const middle = scoreRaw(title, { seeders: 7 }, profile);
    const below = scoreRaw(title, { seeders: 1 }, profile);

    expect(high.score).toBe(46 + 10 + 12);
    expect(middle.score).toBe(46 + 10 + 4);
    expect(below.score).toBe(46 + 10);
    expect(high.reasons).toContain('seeders:120');
    expect(middle.reasons).toContain('seeders:7');
    expect(below.reasons.some((reason) => reason.startsWith('seeders:'))).toBe(false);
  });

  it('prices a closed band only inside its range', () => {
    const title = '[Group] Show - 01 [1080p][PT-BR]';
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: {
        seederTiers: [
          { minSeeders: 40, maxSeeders: 99, weight: 9 },
          { minSeeders: 2, weight: 1 },
        ],
      },
    });

    expect(scoreRaw(title, { seeders: 80 }, profile).score).toBe(46 + 10 + 9);
    expect(scoreRaw(title, { seeders: 120 }, profile).score).toBe(46 + 10 + 1);
    expect(scoreRaw(title, { seeders: 0 }, profile).score).toBe(46 + 10);
  });

  it('uses the first value of the subs set as the PT-BR class for no_ptbr_signal', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: {
        sets: DEFAULT_VALUE_SETS.sets.map((set) => {
          if (set.id !== 'subs') return set;
          const [ptbr, multi, raw, eng, unknown] = set.values;
          return { ...set, values: [multi!, ptbr!, raw!, eng!, unknown!] };
        }),
      },
    });

    const multiRelease = score('[Group] Show - 01 [1080p][Multi-Subs]', profile);
    const ptbrRelease = score('[Group] Show - 01 [1080p][PT-BR]', profile);

    expect(profile.values.sets.find((set) => set.id === 'subs')?.values[0]?.id).toBe('multi');
    expect(multiRelease.verdict).toBe('accepted');
    expect(multiRelease.reasons).not.toContain('no_ptbr_signal');
    expect(ptbrRelease.verdict).toBe('accepted');
    expect(ptbrRelease.reasons).toContain('no_ptbr_signal');
    expect(ptbrRelease.score).toBeGreaterThan(multiRelease.score);
  });

  it('keeps the default parse and score for a custom value that only adds a rule', () => {
    const title = '[Group] Show - 01 [1440p][PT-BR]';
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: {
        sets: DEFAULT_VALUE_SETS.sets.map((set) =>
          set.id === 'resolution'
            ? {
                ...set,
                values: [
                  { id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 },
                  ...set.values,
                ],
              }
            : set,
        ),
      },
    });

    const result = scoreRelease(
      parseRelease(title, profile.values),
      makeRawRelease({ title }),
      profile,
    );

    expect(result.reasons).toContain('resolution:1440p');
    expect(result.score).toBe(46 + 40);
  });

  it('scores a legacy stored release, which only carries the four aliases', () => {
    const title = '[Group] Show - 01 [1080p][BD][PT-BR]';
    const parsed = parseRelease(title);
    const legacy = { ...parsed } as Record<string, unknown>;
    delete legacy['attributes'];

    const result = scoreRelease(
      legacy as unknown as typeof parsed,
      makeRawRelease({ title }),
      DEFAULT_SCORE_PROFILE,
    );

    expect(result).toEqual(score(title));
    expect(result.reasons).toContain('resolution:1080p');
    expect(result.reasons).toContain('source:BD');
  });
});

describe('scoreWithContext — one tracked series is one season (T9.15)', () => {
  const SEASON_ONE: ReleaseContext = { season: 1, episode: 3 };

  const withContext = (title: string, context: ReleaseContext): ScoredRelease =>
    scoreWithContext(
      parseRelease(title),
      makeRawRelease({ title }),
      DEFAULT_SCORE_PROFILE,
      context,
    );

  it('rejects a release of another season outright, keeping the additive score and reasons', () => {
    const title =
      '[Erai-raws] Sousou no Frieren 2nd Season - 03 [1080p CR WEBRip HEVC AAC][MultiSub]';
    const additive = scoreIn(title, SEASON_ONE);
    const gated = withContext(title, SEASON_ONE);

    // The scorer alone only pays `season_mismatch`; a full 73-point release stays accepted.
    expect(additive.verdict).toBe('accepted');
    expect(additive.reasons).toContain('season_mismatch');
    // The wrapper keeps every number and adds nothing but the verdict.
    expect(gated.score).toBe(additive.score);
    expect(gated.reasons).toEqual(additive.reasons);
    expect(gated.verdict).toBe('rejected');
    expect(gated.rejectedReason).toBe('season_mismatch');
  });

  it('leaves the same season, an unnumbered season and a season-less release untouched', () => {
    for (const title of [
      '[Group] Show - 03 [1080p][PT-BR]',
      '[Group] Show S01E03 [1080p][PT-BR]',
      '[Group] Show Movie [1080p][PT-BR]',
    ]) {
      expect(withContext(title, SEASON_ONE)).toEqual(scoreIn(title, SEASON_ONE));
    }
  });

  it('gates nothing when the caller does not know the season', () => {
    const gated = withContext('[Group] Show S02E03 [1080p][PT-BR]', { episode: 3 });

    expect(gated.verdict).toBe('accepted');
    expect(gated.rejectedReason).toBeNull();
  });

  it('isForeignSeason answers only for a positive season that differs from the context', () => {
    expect(isForeignSeason(2, 1)).toBe(true);
    expect(isForeignSeason(1, 1)).toBe(false);
    expect(isForeignSeason(null, 1)).toBe(false);
    expect(isForeignSeason(2, undefined)).toBe(false);
    expect(isForeignSeason(0, 1)).toBe(false);
  });
});

describe('continuesSeason — the season label read as continuity (T18.3)', () => {
  /** Only the two fields the rule reads; the stored parse always carries them. */
  const pack = (season: number | null, episodes: number[]) =>
    ({ season, episodes }) as Pick<ParsedRelease, 'season' | 'episodes'>;

  const range = (start: number, end: number): number[] =>
    Array.from({ length: end - start + 1 }, (_, index) => start + index);

  const INUYASHA = { season: 1, episodesTotal: 167 };

  it('accepts an absolute run inside the tracked range that does not restart at 1', () => {
    expect(continuesSeason(pack(2, range(28, 54)), INUYASHA)).toBe(true);
    // A gap is not a new season: the run is still absolute and inside the range.
    expect(continuesSeason(pack(2, [28, 30, 31]), INUYASHA)).toBe(true);
    expect(continuesSeason(pack(2, [2, 3]), { season: 1, episodesTotal: 3 })).toBe(true);
    // Every named episode must stay inside the range: 4 is outside a 3-episode total.
    expect(continuesSeason(pack(2, [2, 3, 4]), { season: 1, episodesTotal: 3 })).toBe(false);
  });

  it('rejects a run that leaves the tracked range, restarts at 1, or names one episode', () => {
    // 54 is outside a 40-episode series.
    expect(continuesSeason(pack(2, range(28, 54)), { season: 1, episodesTotal: 40 })).toBe(false);
    // Restart: the uploader numbered from 1 for the new season.
    expect(continuesSeason(pack(2, range(1, 27)), INUYASHA)).toBe(false);
    expect(continuesSeason(pack(2, [1, 2]), INUYASHA)).toBe(false);
    // A single number never proves absolute numbering.
    expect(continuesSeason(pack(2, [5]), INUYASHA)).toBe(false);
    expect(continuesSeason(pack(2, []), INUYASHA)).toBe(false);
    expect(continuesSeason(pack(2, [0, 1]), INUYASHA)).toBe(false);
    // Only distinct integers count, and a repeated number is not a run.
    expect(continuesSeason(pack(2, [28, 28]), INUYASHA)).toBe(false);
    expect(continuesSeason(pack(2, [1.5, 2]), INUYASHA)).toBe(false);
  });

  it('proves nothing without a season, a total, or a foreign label', () => {
    expect(continuesSeason(pack(2, range(28, 54)), { episodesTotal: 167 })).toBe(false);
    expect(continuesSeason(pack(2, range(28, 54)), { season: 1 })).toBe(false);
    expect(continuesSeason(pack(2, range(28, 54)), { season: 1, episodesTotal: 0 })).toBe(false);
    expect(continuesSeason(pack(null, range(28, 54)), INUYASHA)).toBe(false);
    expect(continuesSeason(pack(0, range(28, 54)), INUYASHA)).toBe(false);
    // A matching label is `scoreRelease`'s business, not this rule's.
    expect(continuesSeason(pack(1, range(28, 54)), INUYASHA)).toBe(false);
  });
});

describe('scoreWithContext — a foreign label that continues the season (T18.3)', () => {
  const INUYASHA_TOTAL = 167;
  const SEASON_ONE: ReleaseContext = { season: 1, episodesTotal: INUYASHA_TOTAL };
  const INUYASHA_PACK = '[Reza] Inuyasha S2 (028-054) [1080p][PT-BR]';

  const withContext = (title: string, context: ReleaseContext): ScoredRelease =>
    scoreWithContext(
      parseRelease(title),
      makeRawRelease({ title }),
      DEFAULT_SCORE_PROFILE,
      context,
    );

  it('rescues an absolute run, keeping the score and replacing the reason in place', () => {
    const title = INUYASHA_PACK;
    const additive = scoreRelease(
      parseRelease(title),
      makeRawRelease({ title }),
      DEFAULT_SCORE_PROFILE,
      {
        season: 1,
        episode: 28,
      },
    );
    const rescued = withContext(title, { ...SEASON_ONE, episode: 28 });

    expect(rescued.verdict).toBe('accepted');
    expect(rescued.rejectedReason).toBeNull();
    // The title still names another cour, so the −10 stays: coverage is not a price.
    expect(rescued.score).toBe(additive.score);
    expect(rescued.reasons).toContain('season:absolute');
    expect(rescued.reasons).not.toContain('season_mismatch');
    // Same position the scorer pushed the label mismatch into.
    expect(rescued.reasons.indexOf('season:absolute')).toBe(
      additive.reasons.indexOf('season_mismatch'),
    );
  });

  it('keeps the pre-T18.3 verdict when the caller has no episodesTotal', () => {
    const gated = withContext(INUYASHA_PACK, { season: 1, episode: 28 });

    expect(gated.verdict).toBe('rejected');
    expect(gated.rejectedReason).toBe('season_mismatch');
    expect(gated.reasons).toContain('season_mismatch');
  });

  it('keeps rejecting a single episode of another entry, inside or outside the range', () => {
    const frierenFive = withContext(
      '[Erai-raws] Sousou no Frieren 2nd Season - 05 [1080p CR WEBRip HEVC AAC][MultiSub]',
      { season: 1, episodesTotal: 28 },
    );
    const frierenThirtyEight = withContext(
      '[Erai-raws] Sousou no Frieren 2nd Season - 38 [1080p CR WEBRip HEVC AAC][MultiSub]',
      { season: 1, episodesTotal: 28 },
    );
    const swordArtOnline = withContext('[SubsPlease] Sword Art Online S02E12 [1080p][PT-BR]', {
      season: 1,
      episodesTotal: 25,
    });

    for (const scored of [frierenFive, frierenThirtyEight, swordArtOnline]) {
      expect(scored.verdict).toBe('rejected');
      expect(scored.rejectedReason).toBe('season_mismatch');
    }
  });

  it('keeps rejecting a pack whose numbering restarts at 1', () => {
    const restarted = withContext('[Reza] Inuyasha S2 (01-27) [1080p][PT-BR]', {
      season: 1,
      episodesTotal: INUYASHA_TOTAL,
    });

    expect(restarted.verdict).toBe('rejected');
    expect(restarted.rejectedReason).toBe('season_mismatch');
    expect(restarted.reasons).toContain('season_mismatch');
    expect(restarted.reasons).not.toContain('season:absolute');
  });

  it('does not let episodesTotal move any number or reason on a matching season', () => {
    const title = '[Group] Show S01E01 [1080p][PT-BR]';
    const without = withContext(title, { season: 1, episode: 1 });
    const withTotal = withContext(title, { season: 1, episode: 1, episodesTotal: 12 });

    expect(withTotal).toEqual(without);
  });
});

describe('scoreWithContext — an earlier season of the same title is own-season (spec 63)', () => {
  const DBZ_1145 =
    '[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio [Broadcast JPN+ENG+Ocean Dubs][1080p][x264][8bit]';
  const DBZ_PROFILE: SeriesScoreProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
    aliases: ['Dragon Ball Z'],
  });
  const DBZ_CONTEXT: ReleaseContext = { season: 2, episode: 4, episodesTotal: 291 };

  const scoreRawWith =
    (
      profile: SeriesScoreProfile,
      context: ReleaseContext,
    ): ((title: string, raw?: Partial<RawRelease>) => ScoredRelease) =>
    (title, raw = {}) =>
      scoreWithContext(
        parseRelease(title, profile.values),
        makeRawRelease({ title, ...raw }),
        profile,
        context,
      );

  it('rescues the 1145-shaped S01 pack on season 2 as accepted 45 with season:own', () => {
    const result = scoreRawWith(DBZ_PROFILE, DBZ_CONTEXT)(DBZ_1145, {
      seeders: 22,
      category: 'Anime - English-translated',
    });

    expect(result.verdict).toBe('accepted');
    expect(result.rejectedReason).toBeNull();
    expect(result.score).toBe(45);
    expect(result.reasons).toContain('season:own');
    expect(result.reasons).not.toContain('season_mismatch');
    expect(result.reasons).not.toContain('season:match');
  });

  it('does not rescue without an alias match or without aliases at all', () => {
    const noAliases = scoreRawWith(DEFAULT_SCORE_PROFILE, {
      season: 2,
      episode: 4,
    })(DBZ_1145, { seeders: 22, category: 'Anime - English-translated' });
    expect(noAliases.verdict).toBe('rejected');
    expect(noAliases.rejectedReason).toBe('season_mismatch');
    expect(noAliases.reasons).toContain('season_mismatch');
    expect(noAliases.reasons).not.toContain('season:own');

    const otherShow = scoreRawWith(DBZ_PROFILE, DBZ_CONTEXT)(
      '[Group] Dragon Ball Super - S01 (001-039) [1080p][x264]',
      { seeders: 10 },
    );
    expect(otherShow.verdict).toBe('rejected');
    expect(otherShow.rejectedReason).toBe('season_mismatch');
    expect(otherShow.reasons).not.toContain('season:own');
  });

  it('rescues a Tokyo Revengers-shaped S01 against season 4', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      aliases: ['Tokyo Revengers'],
    });
    const result = scoreRawWith(profile, { season: 4, episode: 1 })(
      '[Group] Tokyo Revengers S01E01 [1080p][PT-BR]',
      { seeders: 10 },
    );

    expect(result.verdict).toBe('accepted');
    expect(result.rejectedReason).toBeNull();
    expect(result.reasons).toContain('season:own');
    expect(result.reasons).not.toContain('season_mismatch');
  });

  it('keeps a Kusuriya-shaped S02 rejected when the aliases belong to the tracked season', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      aliases: ['Kusuriya no Hitorigoto 3rd Season', 'The Apothecary Diaries Season 3'],
    });
    const result = scoreRawWith(profile, { season: 3, episode: 1, episodesTotal: 24 })(
      'Kusuriya no Hitorigoto S02 (01-24) [1080p][Multi-Sub]',
      { seeders: 20 },
    );

    expect(result.verdict).not.toBe('accepted');
    expect(result.rejectedReason).toBe('season_mismatch');
    expect(result.reasons).not.toContain('season:own');
  });

  it('keeps a later season rejected (Frieren S02E05, Sword Art Online S02E12)', () => {
    const frieren = scoreRawWith(
      mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['Sousou no Frieren'] }),
      { season: 1, episode: 5, episodesTotal: 28 },
    )('[Erai-raws] Sousou no Frieren 2nd Season - 05 [1080p CR WEBRip HEVC AAC][MultiSub]', {
      seeders: 20,
    });
    const swordArt = scoreRawWith(
      mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['Sword Art Online'] }),
      { season: 1, episode: 12 },
    )('[SubsPlease] Sword Art Online S02E12 [1080p][PT-BR]', { seeders: 20 });

    for (const scored of [frieren, swordArt]) {
      expect(scored.verdict).toBe('rejected');
      expect(scored.rejectedReason).toBe('season_mismatch');
      expect(scored.reasons).toContain('season_mismatch');
      expect(scored.reasons).not.toContain('season:own');
    }
  });

  it('keeps the equal-season match untouched as season:match', () => {
    const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['Show'] });
    const result = scoreRawWith(profile, { season: 1, episode: 1 })(
      '[Group] Show S01E01 [1080p][PT-BR]',
      { seeders: 10 },
    );

    expect(result.verdict).toBe('accepted');
    expect(result.reasons).toContain('season:match');
    expect(result.reasons).not.toContain('season:own');
  });
});

describe('compareScoredReleases', () => {
  const accepted = { score: 10, verdict: 'accepted' as const, rejectedReason: null, reasons: [] };
  const acceptedHigh = {
    score: 50,
    verdict: 'accepted' as const,
    rejectedReason: null,
    reasons: [],
  };
  const unsure = { score: 99, verdict: 'unsure' as const, rejectedReason: null, reasons: [] };
  const rejected = {
    score: 100,
    verdict: 'rejected' as const,
    rejectedReason: 'rejected_term:camrip',
    reasons: [],
  };

  it('orders accepted → unsure → rejected before comparing scores', () => {
    expect([rejected, unsure, accepted].sort(compareScoredReleases)).toEqual([
      accepted,
      unsure,
      rejected,
    ]);
  });

  it('orders by score descending inside a verdict', () => {
    expect([accepted, acceptedHigh].sort(compareScoredReleases)).toEqual([acceptedHigh, accepted]);
    expect(compareScoredReleases(unsure, unsure)).toBe(0);
  });
});
