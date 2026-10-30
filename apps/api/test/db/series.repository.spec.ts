import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DuplicateAnilistIdError } from '../../src/db/index.js';
import { createTempDatabase } from './helpers.js';
import type { TempDatabase } from './helpers.js';

const YAGATE = {
  anilistId: 104103,
  malId: 40056,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: ['Bloom Into You', 'Yagate Kimi ni Naru'],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: './data/animes/Yagate Kimi ni Naru',
  coverImage: 'https://example.test/cover.jpg',
};

describe('KnexSeriesRepository', () => {
  let temp: TempDatabase;

  beforeEach(async () => {
    temp = await createTempDatabase();
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  it('inserts and reads back a series with camelCase domain fields', async () => {
    const created = await temp.context.series.create(YAGATE);

    expect(created.id).toBeGreaterThan(0);
    expect(created.anilistId).toBe(104103);
    expect(created.titleRomaji).toBe('Yagate Kimi ni Naru');
    expect(created.synonyms).toEqual(['Bloom Into You', 'Yagate Kimi ni Naru']);
    expect(created.monitored).toBe(true);
    expect(created.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(await temp.context.series.findById(created.id)).toEqual(created);
    expect(await temp.context.series.findByAnilistId(104103)).toEqual(created);
  });

  it('applies defaults for the optional columns', async () => {
    const created = await temp.context.series.create({
      anilistId: 21,
      titleRomaji: 'One Piece',
      format: 'TV',
      rootFolder: './data/animes/One Piece',
    });

    expect(created.malId).toBeNull();
    expect(created.titleEnglish).toBeNull();
    expect(created.synonyms).toEqual([]);
    expect(created.year).toBeNull();
    expect(created.episodesTotal).toBeNull();
    expect(created.coverImage).toBeNull();
    expect(created.monitored).toBe(true);
  });

  it('refuses a second series with the same anilist id and persists nothing', async () => {
    await temp.context.series.create(YAGATE);

    await expect(temp.context.series.create(YAGATE)).rejects.toBeInstanceOf(
      DuplicateAnilistIdError,
    );
    expect(await temp.context.series.count()).toBe(1);
  });

  it('lists series and filters by monitored', async () => {
    await temp.context.series.create(YAGATE);
    const off = await temp.context.series.create({
      anilistId: 1,
      titleRomaji: 'Cowboy Bebop',
      format: 'TV',
      rootFolder: './data/animes/Cowboy Bebop',
      monitored: false,
    });

    expect(await temp.context.series.list()).toHaveLength(2);
    const monitored = await temp.context.series.list({ monitored: true });
    expect(monitored.map((series) => series.anilistId)).toEqual([104103]);
    const unmonitored = await temp.context.series.list({ monitored: false });
    expect(unmonitored.map((series) => series.id)).toEqual([off.id]);
  });

  it('patches only the provided fields', async () => {
    const created = await temp.context.series.create(YAGATE);

    const patched = await temp.context.series.update(created.id, { monitored: false });
    expect(patched?.monitored).toBe(false);
    expect(patched?.titleRomaji).toBe('Yagate Kimi ni Naru');
    expect(patched?.rootFolder).toBe(YAGATE.rootFolder);

    const renamed = await temp.context.series.update(created.id, {
      titleRomaji: 'Bloom Into You',
      rootFolder: './data/animes/Bloom Into You',
    });
    expect(renamed?.titleRomaji).toBe('Bloom Into You');
    expect(renamed?.rootFolder).toBe('./data/animes/Bloom Into You');
    expect(renamed?.monitored).toBe(false);
  });

  it('returns null when updating or reading a missing series', async () => {
    expect(await temp.context.series.update(999, { monitored: true })).toBeNull();
    expect(await temp.context.series.findById(999)).toBeNull();
    expect(await temp.context.series.findByAnilistId(999)).toBeNull();
  });

  it('deletes the series and cascades to episodes, files, releases and queue items', async () => {
    const series = await temp.context.series.create(YAGATE);
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 1 }]);
    expect(episode).toBeDefined();
    const episodeId = episode?.id ?? 0;

    await temp.context.episodes.saveFile({
      episodeId,
      path: '/animes/x/S01E01.mkv',
      size: 1024,
    });
    const [release] = await temp.context.releases.insertMany([
      { seriesId: series.id, indexer: 'nyaa', title: 'x', guid: 'g1', size: 10 },
    ]);
    expect(release).toBeDefined();

    await temp.context.queue.create({
      seriesId: series.id,
      releaseId: release?.id ?? null,
      episodes: [1],
    });

    expect(await temp.context.series.delete(series.id)).toBe(true);
    expect(await temp.context.series.count()).toBe(0);
    expect(await temp.context.episodes.countBySeries(series.id)).toBe(0);
    expect(await temp.context.episodes.findFile(episodeId)).toBeNull();
    expect(await temp.context.releases.count()).toBe(0);
    expect(await temp.context.queue.count()).toBe(0);
  });

  it('reports a false delete for an unknown id', async () => {
    expect(await temp.context.series.delete(12345)).toBe(false);
  });
});
