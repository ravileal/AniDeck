import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '@ravileal/anime-tracker-indexers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../index.js';
import type { DatabaseContext } from '../index.js';

/**
 * T9.11: `series.score_profile` round-trips a complete `SeriesScoreProfile`, and a corrupt or
 * unknown shape reads back as `null` (the defaults still score) instead of crashing a series read.
 */

const YAGATE = {
  anilistId: 104103,
  titleRomaji: 'Yagate Kimi ni Naru',
  format: 'TV',
  rootFolder: './data/animes/Yagate Kimi ni Naru',
};

const customProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
  preferredGroups: ['SubsPlease'],
  maxSizeGb: 8,
  weights: { subsEng: 5, res1080p: 40 },
});

let dir: string;
let context: DatabaseContext;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'anime-tracker-score-profile-'));
  context = await openDatabase({ path: join(dir, 'test.db'), migrate: true });
});

afterEach(async () => {
  await context.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('KnexSeriesRepository.scoreProfile', () => {
  it('starts as null and writes/reads a complete profile back unchanged', async () => {
    const created = await context.series.create(YAGATE);
    expect(created.scoreProfile).toBeNull();

    const updated = await context.series.update(created.id, { scoreProfile: customProfile });
    expect(updated?.scoreProfile).toEqual(customProfile);

    const read = await context.series.findById(created.id);
    expect(read?.scoreProfile).toEqual(customProfile);
    expect(read?.scoreProfile?.weights.subsEng).toBe(5);
    expect(read?.scoreProfile?.weights.titleMatch).toBe(DEFAULT_SCORE_PROFILE.weights.titleMatch);
  });

  it('clears the profile with null and keeps other fields untouched', async () => {
    const created = await context.series.create(YAGATE);
    await context.series.update(created.id, { scoreProfile: customProfile, monitored: false });

    const cleared = await context.series.update(created.id, { scoreProfile: null });
    expect(cleared?.scoreProfile).toBeNull();
    expect(cleared?.monitored).toBe(false);
    expect(cleared?.titleRomaji).toBe(YAGATE.titleRomaji);
  });

  it('treats invalid JSON and a profile that no longer validates as null', async () => {
    const created = await context.series.create(YAGATE);

    await context.knex('series').where('id', created.id).update({ score_profile: '{not json' });
    expect((await context.series.findById(created.id))?.scoreProfile).toBeNull();

    await context
      .knex('series')
      .where('id', created.id)
      .update({ score_profile: JSON.stringify({ weights: { subsEng: 'nope' } }) });
    expect((await context.series.findById(created.id))?.scoreProfile).toBeNull();
  });

  it('returns null when updating a missing series', async () => {
    expect(await context.series.update(999, { scoreProfile: customProfile })).toBeNull();
  });
});

/**
 * The batch metadata backfill's work list and its two additive writes, against real SQLite.
 *
 * The predicate is the contract and it has no status filter: a `FINISHED` or `NOT_YET_RELEASED` row
 * is exactly as much a candidate as a `RELEASING` one, because the airing scan this backfill exists
 * to complement only ever visits the latter.
 */
describe('KnexSeriesRepository — metadata backfill selection and additive writes', () => {
  const bare = (anilistId: number, overrides: Record<string, unknown> = {}) => ({
    anilistId,
    titleRomaji: `Series ${anilistId}`,
    format: 'TV',
    rootFolder: `./data/animes/Series ${anilistId}`,
    ...overrides,
  });

  const seed = async (): Promise<void> => {
    // 1: no banner, no genres (a row from before either column had a value) — the worst case.
    await context.series.create(bare(1, { airingStatus: 'FINISHED' }));
    // 2: banner but no genres — Death Note in the sandbox: the screen has artwork, no chips.
    await context.series.create(
      bare(2, {
        airingStatus: 'RELEASING',
        bannerImage: 'https://img.example/2.jpg',
      }),
    );
    // 3: genres but no banner — Tokyo Revengers in the sandbox.
    await context.series.create(
      bare(3, { airingStatus: 'NOT_YET_RELEASED', genres: ['Action', 'Drama'] }),
    );
    // 4: complete — never a candidate. The synopsis also has its pt-BR text, because a present
    // original with no translation is a T41 candidate.
    await context.series.create(
      bare(4, {
        airingStatus: 'FINISHED',
        bannerImage: 'https://img.example/4.jpg',
        genres: ['Comedy'],
        studios: ['Studio X'],
        averageScore: 80,
        description: 'Synopsis.',
        descriptionPt: 'Sinopse.',
        descriptionTranslatedAt: '2026-11-16T00:00:00.000Z',
      }),
    );
  };

  it('selects every incomplete row, in any status, ordered by id', async () => {
    await seed();

    const candidates = await context.series.listNeedingMetadata(10);

    expect(candidates.map((row) => row.anilistId)).toEqual([1, 2, 3]);
    expect(await context.series.countNeedingMetadata()).toBe(3);
  });

  it('respects the limit without changing the order', async () => {
    await seed();

    const page = await context.series.listNeedingMetadata(2);

    expect(page.map((row) => row.anilistId)).toEqual([1, 2]);
    expect(await context.series.countNeedingMetadata()).toBe(3);
  });

  it('drops a row from the work list once it has both a banner and a genre', async () => {
    await seed();
    const [first] = await context.series.listNeedingMetadata(1);
    if (first === undefined) throw new Error('expected at least one candidate');

    await context.series.updateBannerImage(first.id, 'https://img.example/1.jpg');
    await context.series.updateMetadata(first.id, {
      genres: ['Action'],
      studios: [],
      averageScore: null,
    });

    const remaining = await context.series.listNeedingMetadata(10);
    expect(remaining.map((row) => row.anilistId)).not.toContain(1);
    expect(await context.series.countNeedingMetadata()).toBe(2);
  });

  it('keeps genres, studios, score and synopsis when the incoming answer is empty', async () => {
    const created = await context.series.create(bare(5, { airingStatus: 'FINISHED' }));

    await context.series.updateMetadata(created.id, {
      genres: ['Drama', 'Romance'],
      studios: ['Troyca'],
      averageScore: 78,
      description: '  Bloom into you.  ',
    });
    // AniList answering nothing at all: the second write must change no column.
    await context.series.updateMetadata(created.id, {
      genres: [],
      studios: [],
      averageScore: null,
      description: null,
    });

    const row = await context.series.findById(created.id);
    expect(row).toMatchObject({
      genres: ['Drama', 'Romance'],
      studios: ['Troyca'],
      averageScore: 78,
      description: 'Bloom into you.',
    });
  });

  it('round-trips the synopsis through the column, and a row without one answers null', async () => {
    const withDescription = await context.series.create(bare(6, { description: 'A synopsis.' }));
    const without = await context.series.create(bare(7));

    expect((await context.series.findById(withDescription.id))?.description).toBe('A synopsis.');
    expect((await context.series.findById(without.id))?.description).toBeNull();
  });

  it('selects a row whose original synopsis has no pt-BR translation yet (T41)', async () => {
    // Complete appearance but an untranslated synopsis: the refresh must still visit it.
    const untranslated = await context.series.create(
      bare(8, {
        bannerImage: 'https://img.example/8.jpg',
        genres: ['Drama'],
        description: 'Sequel to Tokyo Revengers.',
      }),
    );
    // No synopsis at all is not a translation candidate: there is nothing to translate.
    const silent = await context.series.create(
      bare(9, { bannerImage: 'https://img.example/9.jpg', genres: ['Action'] }),
    );

    const candidates = await context.series.listNeedingMetadata(10);

    expect(candidates.map((row) => row.id)).toContain(untranslated.id);
    expect(candidates.map((row) => row.id)).not.toContain(silent.id);
  });

  it('writes and clears the pt-BR pair, keeping the original untouched (T41)', async () => {
    const created = await context.series.create(
      bare(10, { description: 'Sequel to Tokyo Revengers.' }),
    );

    const translated = await context.series.updateDescriptionTranslation(created.id, {
      descriptionPt: 'Sequência de Tokyo Revengers.',
      translatedAt: '2026-11-16T00:00:00.000Z',
    });
    expect(translated).toMatchObject({
      description: 'Sequel to Tokyo Revengers.',
      descriptionPt: 'Sequência de Tokyo Revengers.',
      descriptionTranslatedAt: '2026-11-16T00:00:00.000Z',
    });

    const cleared = await context.series.updateDescriptionTranslation(created.id, {
      descriptionPt: null,
      translatedAt: null,
    });
    expect(cleared).toMatchObject({
      description: 'Sequel to Tokyo Revengers.',
      descriptionPt: null,
      descriptionTranslatedAt: null,
    });
  });
});

/**
 * T42 — the local half of the metadata search.
 *
 * Four title fields and the JSON synonyms column, every token required, and a cap so the ranking
 * stage never sees the whole library. Tokens arrive normalised from `tokenizeQuery`; the SQL guard
 * additionally refuses LIKE metacharacters so a token can never turn into a wildcard.
 */
describe('KnexSeriesRepository.searchTitles', () => {
  const row = (anilistId: number, overrides: Record<string, unknown> = {}) => ({
    anilistId,
    titleRomaji: `Series ${anilistId}`,
    format: 'TV',
    rootFolder: `./data/animes/Series ${anilistId}`,
    ...overrides,
  });

  it('finds a stored synonym and a native title by their own words', async () => {
    const yagate = await context.series.create(
      row(1, {
        titleRomaji: 'Yagate Kimi ni Naru',
        titleEnglish: 'Bloom Into You',
        titleNative: 'やがて君になる',
        synonyms: ['YagaKimi', 'Bloom Into You'],
      }),
    );
    const inuyasha = await context.series.create(
      row(2, { titleRomaji: 'Inuyasha', titleNative: '犬夜叉' }),
    );
    await context.series.create(row(3, { titleRomaji: 'Tokyo Revengers' }));

    const synonym = await context.series.searchTitles(['bloom', 'into', 'you'], 50);
    expect(synonym.map((series) => series.id)).toEqual([yagate.id]);

    const native = await context.series.searchTitles(['犬夜叉'], 50);
    expect(native.map((series) => series.id)).toEqual([inuyasha.id]);
  });

  it('requires every token across the four columns, so a partial phrase is not a candidate', async () => {
    await context.series.create(row(1, { titleRomaji: 'Shingeki no Kyojin' }));

    expect(await context.series.searchTitles(['shingeki', 'naruto'], 50)).toEqual([]);
    expect(await context.series.searchTitles(['shingeki', 'kyojin'], 50)).toHaveLength(1);
  });

  it('is case-insensitive for latin titles and caps the candidate list', async () => {
    await context.series.create(row(1, { titleRomaji: 'Yagate Kimi ni Naru' }));
    await context.series.create(row(2, { titleRomaji: 'Yagate Kimi ni Naru OVA' }));

    expect(await context.series.searchTitles(['YAGATE'], 50)).toHaveLength(2);
    expect(await context.series.searchTitles(['yagate'], 1)).toHaveLength(1);
    expect(await context.series.searchTitles(['yagate'], 0)).toEqual([]);
  });

  it('answers nothing for an empty token list and treats LIKE metacharacters literally', async () => {
    await context.series.create(row(1, { titleRomaji: 'Yagate Kimi ni Naru' }));

    expect(await context.series.searchTitles([], 50)).toEqual([]);
    expect(await context.series.searchTitles(['   '], 50)).toEqual([]);
    // `%` would match everything as a wildcard; the repository escapes it to nothing.
    expect(await context.series.searchTitles(['%'], 50)).toEqual([]);
  });
});
