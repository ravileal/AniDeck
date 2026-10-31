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
