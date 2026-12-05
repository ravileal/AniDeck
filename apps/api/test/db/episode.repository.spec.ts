import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDatabase } from './helpers.js';
import type { TempDatabase } from './helpers.js';
import type { Series } from '../../src/db/index.js';

const createSeries = async (temp: TempDatabase): Promise<Series> =>
  temp.context.series.create({
    anilistId: 104103,
    titleRomaji: 'Yagate Kimi ni Naru',
    format: 'TV',
    rootFolder: './data/animes/Yagate Kimi ni Naru',
  });

describe('KnexEpisodeRepository', () => {
  let temp: TempDatabase;
  let series: Series;

  beforeEach(async () => {
    temp = await createTempDatabase();
    series = await createSeries(temp);
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  it('materialises episodes and returns them in season/number order', async () => {
    const created = await temp.context.episodes.createMany(series.id, [
      { season: 1, number: 2, title: 'Second', airDate: '2018-10-12' },
      { season: 1, number: 1 },
      { season: 2, number: 1 },
    ]);

    expect(created.map((episode) => `${episode.season}x${episode.number}`)).toEqual([
      '1x1',
      '1x2',
      '2x1',
    ]);
    expect(created[0]?.hasFile).toBe(false);
    expect(created[0]?.monitored).toBe(true);
    expect(created[0]?.file).toBeNull();
    expect(created[1]?.title).toBe('Second');
    expect(await temp.context.episodes.countBySeries(series.id)).toBe(3);
  });

  it('is idempotent on (series, season, number)', async () => {
    await temp.context.episodes.createMany(series.id, [
      { season: 1, number: 1 },
      { season: 1, number: 2 },
    ]);
    const again = await temp.context.episodes.createMany(series.id, [
      { season: 1, number: 1, title: 'ignored' },
      { season: 1, number: 2 },
      { season: 1, number: 3 },
    ]);

    expect(await temp.context.episodes.countBySeries(series.id)).toBe(3);
    expect(again).toHaveLength(3);
    expect(again[0]?.title).toBeNull();
  });

  it('returns an empty array for an empty insert', async () => {
    expect(await temp.context.episodes.createMany(series.id, [])).toEqual([]);
  });

  it('filters by season and by monitored', async () => {
    await temp.context.episodes.createMany(series.id, [
      { season: 1, number: 1 },
      { season: 1, number: 2 },
      { season: 2, number: 1 },
    ]);

    expect(await temp.context.episodes.listBySeries(series.id, { season: 1 })).toHaveLength(2);

    const [, second] = await temp.context.episodes.listBySeries(series.id, { season: 1 });
    expect(second).toBeDefined();
    await temp.context.episodes.setMonitored(second?.id ?? 0, false);
    const monitored = await temp.context.episodes.listBySeries(series.id, { monitored: true });
    expect(monitored.map((episode) => episode.id)).not.toContain(second?.id);
  });

  it('saves an episode file, replaces it on re-import and exposes it on the episode', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 1 }]);
    const episodeId = episode?.id ?? 0;

    const first = await temp.context.episodes.saveFile({
      episodeId,
      path: '/animes/Yagate Kimi ni Naru/S01E01.mkv',
      size: 1_234_567_890,
      quality: '1080p',
      releaseGroup: 'Erai-raws',
    });
    expect(first.episodeId).toBe(episodeId);
    expect(first.size).toBe(1_234_567_890);
    expect(first.importedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const replaced = await temp.context.episodes.saveFile({
      episodeId,
      path: '/animes/Yagate Kimi ni Naru/S01E01 - fixed.mkv',
      size: 42,
    });
    expect(replaced.id).toBe(first.id);
    expect(replaced.path).toContain('fixed');
    expect(replaced.quality).toBeNull();
    expect(replaced.releaseGroup).toBeNull();

    const loaded = await temp.context.episodes.findById(episodeId);
    expect(loaded?.file).toEqual(replaced);
    expect(await temp.context.episodes.findFile(episodeId)).toEqual(replaced);
  });

  it('writes a file only when the episode has none, never replacing an import (T91)', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 1 }]);
    const episodeId = episode?.id ?? 0;
    const imported = await temp.context.episodes.saveFile({
      episodeId,
      path: '/animes/Yagate Kimi ni Naru/S01E01.mkv',
      size: 10,
      quality: '1080p',
      queueItemId: 'queue-1',
    });

    // The scan's write loses to the row that already exists — that is the whole point.
    const wrote = await temp.context.episodes.saveFileIfAbsent({
      episodeId,
      path: '/animes/Yagate Kimi ni Naru/elsewhere.mkv',
      size: 2,
    });
    expect(wrote).toBe(false);
    expect(await temp.context.episodes.findFile(episodeId)).toEqual(imported);

    // On an episode with no file it writes the scan's row, once.
    const [second] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 2 }]);
    const secondId = second?.id ?? 0;
    const options = { episodeId: secondId, path: '/b.mkv', size: 3, method: 'none' as const };
    expect(await temp.context.episodes.saveFileIfAbsent(options)).toBe(true);
    expect(await temp.context.episodes.saveFileIfAbsent({ ...options, path: '/b-again.mkv' })).toBe(
      false,
    );
    expect((await temp.context.episodes.findFile(secondId))?.path).toBe('/b.mkv');
  });

  it('flags has_file and clears the file', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 1 }]);
    const episodeId = episode?.id ?? 0;

    expect((await temp.context.episodes.setHasFile(episodeId, true))?.hasFile).toBe(true);
    expect((await temp.context.episodes.setHasFile(episodeId, false))?.hasFile).toBe(false);

    await temp.context.episodes.saveFile({ episodeId, path: '/x.mkv', size: 1 });
    expect(await temp.context.episodes.removeFile(episodeId)).toBe(true);
    expect(await temp.context.episodes.removeFile(episodeId)).toBe(false);
    expect(await temp.context.episodes.findFile(episodeId)).toBeNull();
    expect((await temp.context.episodes.findById(episodeId))?.file).toBeNull();
  });

  it('writes the watched marker and drops the playback progress on unmark (T45)', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 1 }]);
    const episodeId = episode?.id ?? 0;
    await temp.context.progress.upsert({
      episodeId,
      positionSeconds: 900,
      durationSeconds: 1000,
    });

    expect((await temp.context.episodes.setWatched(episodeId, true))?.watched).toBe(true);
    // Marking is a user fact, not a progress rewrite: the stored position is untouched.
    expect(await temp.context.progress.find(episodeId)).not.toBeNull();

    expect((await temp.context.episodes.setWatched(episodeId, false))?.watched).toBe(false);
    // Unmarking clears the derived verdict with it, or the 15% rule would re-mark the episode.
    expect(await temp.context.progress.find(episodeId)).toBeNull();
  });

  /**
   * T52: the measured defect. `removeFile` used to drop the file row and `has_file` and leave the
   * `episode_progress` row behind, so the watched time (and the derived ✓) survived the delete and
   * came back with the next import. The three writes are one transaction, and a re-import starts
   * from zero instead of inheriting the position of a file the user deleted.
   */
  it('drops the file row, the progress row and has_file, keeping watched by default (T52)', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 1 }]);
    const episodeId = episode?.id ?? 0;
    await temp.context.episodes.saveFile({ episodeId, path: '/x.mkv', size: 1 });
    await temp.context.episodes.setHasFile(episodeId, true);
    await temp.context.episodes.setWatched(episodeId, true);
    await temp.context.progress.upsert({
      episodeId,
      positionSeconds: 60,
      durationSeconds: 600,
    });

    expect(await temp.context.episodes.removeFile(episodeId)).toBe(true);

    expect(await temp.context.progress.find(episodeId)).toBeNull();
    expect(await temp.context.episodes.findFile(episodeId)).toBeNull();
    // The default is the queue-cancel path: the file goes, the user's marker stays (T45).
    expect(await temp.context.episodes.findById(episodeId)).toMatchObject({
      hasFile: false,
      watched: true,
      file: null,
    });

    // The re-import starts from zero: no timing of the deleted file survives anywhere.
    await temp.context.episodes.saveFile({ episodeId, path: '/x.mkv', size: 1 });
    await temp.context.episodes.setHasFile(episodeId, true);
    expect(await temp.context.progress.find(episodeId)).toBeNull();
    expect(await temp.context.episodes.findById(episodeId)).toMatchObject({ hasFile: true });
  });

  it('clears watched when the episode-file delete asks for it (lane api-episode-lifecycle)', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 2 }]);
    const episodeId = episode?.id ?? 0;
    await temp.context.episodes.saveFile({ episodeId, path: '/y.mkv', size: 1 });
    await temp.context.episodes.setHasFile(episodeId, true);
    await temp.context.episodes.setWatched(episodeId, true);

    expect(await temp.context.episodes.removeFile(episodeId, { clearWatched: true })).toBe(true);

    expect(await temp.context.episodes.findById(episodeId)).toMatchObject({
      hasFile: false,
      watched: false,
      file: null,
    });
  });

  it('returns null for unknown episode ids', async () => {
    expect(await temp.context.episodes.findById(4242)).toBeNull();
    expect(await temp.context.episodes.setMonitored(4242, true)).toBeNull();
    expect(await temp.context.episodes.setHasFile(4242, true)).toBeNull();
    expect(await temp.context.episodes.setWatched(4242, true)).toBeNull();
    expect(await temp.context.episodes.findFile(4242)).toBeNull();
  });

  it('drops the file row when the episode is deleted', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ season: 1, number: 1 }]);
    const episodeId = episode?.id ?? 0;
    await temp.context.episodes.saveFile({ episodeId, path: '/x.mkv', size: 7 });

    await temp.context.knex('episodes').where('id', episodeId).del();
    expect(await temp.context.episodes.findFile(episodeId)).toBeNull();
  });
});
