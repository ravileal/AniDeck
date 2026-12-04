import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import type { NewSeries, Series } from '../db/types.js';
import { LibraryScanController } from './library-scan.controller.js';
import { LibraryScanService, seasonOfFile } from './library-scan.service.js';

/**
 * T36 — library scan.
 *
 * The five scenarios the task names, plus the two properties that make the use case safe to run on
 * a real library twice: `dryRun` writes nothing, and a second run registers nothing. Every test
 * works on a real (temporary) directory tree and a real SQLite database, because both halves are
 * the point — the folder has to be read from disk and the row has to survive a read-back exactly as
 * the importer writes it (`path` = `source_path` = the real path, `method: 'none'`).
 */

/** One library episode. Sparse on purpose: `truncate` gives the size without 30 MB of writes. */
const EPISODE_BYTES = 30 * 1024 * 1024;

const makeVideo = async (file: string, size = EPISODE_BYTES): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '');
  await truncate(file, size);
};

let context: DatabaseContext;
let root: string;
let service: LibraryScanService;
let anilistId = 900_000;

const addSeries = async (input: Omit<NewSeries, 'anilistId' | 'format' | 'rootFolder'>) => {
  anilistId += 1;
  return context.series.create({
    anilistId,
    format: 'TV',
    rootFolder: `/library/${input.titleRomaji}`,
    ...input,
  });
};

/** The real row of `Tokyo Revengers: Santen Sensou-hen` from the sandbox metadata. */
const addTokyoRevengers = (): Promise<Series> =>
  addSeries({
    titleRomaji: 'Tokyo Revengers: Santen Sensou-hen',
    titleEnglish: 'Tokyo Revengers: War of the Three Titans Arc',
    synonyms: ['Tokyo Revengers (Sequel)'],
  });

/** Two series that both answer to `Mono`: the folder cannot choose, and neither does the scan. */
const addTwoMonos = async (): Promise<[Series, Series]> => [
  await addSeries({ titleRomaji: 'Mono' }),
  await addSeries({ titleRomaji: 'Mono' }),
];

const fileOf = async (series: Series, season: number, number: number) => {
  const episodes = await context.episodes.listBySeries(series.id, { season });
  return episodes.find((episode) => episode.number === number) ?? null;
};

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'anime-library-scan-'));
  context = await openDatabase({ path: ':memory:', migrate: true });
  service = new LibraryScanService(
    { libraryPath: root } as unknown as AppConfig,
    context.series,
    context.episodes,
  );
});

afterEach(async () => {
  await context.close();
  await rm(root, { recursive: true, force: true });
});

describe('LibraryScanService — folder and filename resolution', () => {
  it('registers a Season folder episode with the real path the importer would write', async () => {
    const series = await addTokyoRevengers();
    const file = path.join(
      root,
      'Tokyo Revengers',
      'Season 4',
      'Tokyo Revengers - S04E06 - Shows Her Color HDTV-1080p.mkv',
    );
    await makeVideo(file);

    const result = await service.scan();

    expect(result).toMatchObject({ scanned: 1, registered: 1, skipped: 0, dryRun: false });
    expect(result.ambiguous).toEqual([]);

    const episode = await fileOf(series, 4, 6);
    expect(episode).not.toBeNull();
    expect(episode?.hasFile).toBe(true);
    expect(episode?.file).toMatchObject({
      path: file,
      sourcePath: file,
      method: 'none',
      size: EPISODE_BYTES,
    });
    // The row is a fact about a file that was not moved: `imported_at` is stamped, quality unknown.
    expect(episode?.file?.quality).toBeNull();
    expect(String(episode?.file?.importedAt)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('reads the episode from a bare ` - 04 [` name and the season from the folder', async () => {
    const series = await addTokyoRevengers();
    const file = path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - 04 [1080p].mkv');
    await makeVideo(file);

    const result = await service.scan();

    expect(result).toMatchObject({ scanned: 1, registered: 1, skipped: 0 });
    const episode = await fileOf(series, 4, 4);
    expect(episode?.hasFile).toBe(true);
    expect(episode?.file?.path).toBe(file);
  });

  it('defaults to season 1 when neither the folder nor the name carries a season', async () => {
    const series = await addSeries({ titleRomaji: 'Flying Witch' });
    const file = path.join(root, 'Flying Witch', 'Flying Witch - 03 [1080p].mkv');
    await makeVideo(file);

    await service.scan();

    const episode = await fileOf(series, 1, 3);
    expect(episode?.hasFile).toBe(true);
  });

  it('falls back to the series own season, not to 1, when the folder is flat', async () => {
    // The real layout: the fourth season lives in `Tokyo Revengers/` with ` - 02 ` names. Filing it
    // under season 1 would invent a season the series does not have.
    const series = await addSeries({
      titleRomaji: 'Tokyo Revengers: Santen Sensou-hen',
      seasonIndex: 4,
    });
    const file = path.join(
      root,
      'Tokyo Revengers',
      '[Erai-raws] Tokyo Revengers - Santen Sensou Hen - 02 [1080p].mkv',
    );
    await makeVideo(file);

    await service.scan();

    const episode = await fileOf(series, 4, 2);
    expect(episode?.hasFile).toBe(true);
    expect(await fileOf(series, 1, 2)).toBeNull();
  });

  it('reads `S04` as a folder name and a year in the file name is not an episode', async () => {
    const series = await addTokyoRevengers();
    const folderSeason = path.join(root, 'Tokyo Revengers', 'S04', 'Tokyo Revengers - 06.mkv');
    await makeVideo(folderSeason);

    expect(seasonOfFile(folderSeason, path.join(root, 'Tokyo Revengers'))).toBe(4);
    // `2021` is a year, not episode 2021: `parseRelease` refuses it, so the file is `no_episode`.
    const withYear = path.join(root, 'Tokyo Revengers', 'Tokyo Revengers 2021.mkv');
    await makeVideo(withYear);

    const result = await service.scan();

    expect(result.registered).toBe(1);
    expect(result.ambiguous).toEqual([{ path: withYear, reason: 'no_episode' }]);
    expect((await fileOf(series, 4, 6))?.hasFile).toBe(true);
  });
});

describe('LibraryScanService — refusing to guess', () => {
  it('answers ambiguous instead of picking one of two series with the same title', async () => {
    const [first, second] = await addTwoMonos();
    const folder = path.join(root, 'Mono');
    await makeVideo(path.join(folder, 'Mono - 01 [1080p].mkv'));

    const result = await service.scan();

    expect(result).toMatchObject({ scanned: 0, registered: 0, skipped: 0 });
    expect(result.ambiguous).toEqual([{ path: folder, reason: 'title_ambiguous' }]);
    expect(await fileOf(first, 1, 1)).toBeNull();
    expect(await fileOf(second, 1, 1)).toBeNull();
  });

  it('answers no_episode for a video with no number and registers nothing for it', async () => {
    await addTokyoRevengers();
    const file = path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - Opening.mkv');
    await makeVideo(file);

    const result = await service.scan();

    expect(result).toMatchObject({ scanned: 1, registered: 0, skipped: 0 });
    expect(result.ambiguous).toEqual([{ path: file, reason: 'no_episode' }]);
  });

  it('reports a folder that matches no series at all', async () => {
    await addTokyoRevengers();
    const folder = path.join(root, 'Some Other Show');
    await makeVideo(path.join(folder, 'Some Other Show - 01.mkv'));

    const result = await service.scan();

    expect(result.ambiguous).toEqual([{ path: folder, reason: 'title_unknown' }]);
    expect(result.registered).toBe(0);
  });
});

describe('LibraryScanService — what it ignores', () => {
  it('ignores `.part` files, samples and files under 20 MB', async () => {
    const series = await addTokyoRevengers();
    const season = path.join(root, 'Tokyo Revengers', 'Season 4');
    const part = path.join(season, 'Tokyo Revengers - S04E07 - Partial.mkv.part');
    const sample = path.join(season, 'Tokyo Revengers - S04E08 - sample.mkv');
    const tiny = path.join(season, 'Tokyo Revengers - S04E09 - Teaser.mkv');
    const real = path.join(season, 'Tokyo Revengers - S04E10 - Real.mkv');

    await makeVideo(part);
    await makeVideo(sample);
    await makeVideo(tiny, 5 * 1024 * 1024);
    await makeVideo(real);

    const result = await service.scan();

    expect(result).toMatchObject({ scanned: 1, registered: 1, skipped: 0 });
    for (const number of [7, 8, 9]) {
      expect(await fileOf(series, 4, number)).toBeNull();
    }
    expect((await fileOf(series, 4, 10))?.file?.path).toBe(real);
  });
});

describe('LibraryScanService — idempotency and dry run', () => {
  it('registers nothing on a second run', async () => {
    await addTokyoRevengers();
    await makeVideo(
      path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - S04E06 - Color.mkv'),
    );
    await makeVideo(
      path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - S04E04 - Other.mkv'),
    );

    const first = await service.scan();
    const second = await service.scan();

    expect(first).toMatchObject({ scanned: 2, registered: 2, skipped: 0 });
    expect(second).toMatchObject({ scanned: 2, registered: 0, skipped: 2 });
    expect(await context.knex('episode_files').count({ total: '*' })).toEqual([{ total: 2 }]);
  });

  it('keeps the file the user already has for an episode instead of overwriting it', async () => {
    const series = await addTokyoRevengers();
    const [episode] = await context.episodes.createMany(series.id, [{ season: 4, number: 6 }]);
    if (episode === undefined) throw new Error('episode was not materialised');
    await context.episodes.saveFile({
      episodeId: episode.id,
      path: '/library/Tokyo Revengers/chosen-by-the-user.mkv',
      method: 'none',
      size: 1,
    });

    await makeVideo(
      path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - S04E06 - Color.mkv'),
    );
    const result = await service.scan();

    expect(result).toMatchObject({ registered: 0, skipped: 1 });
    expect((await fileOf(series, 4, 6))?.file?.path).toBe(
      '/library/Tokyo Revengers/chosen-by-the-user.mkv',
    );
  });

  it('dryRun counts what it would write and leaves the database untouched', async () => {
    await addTokyoRevengers();
    await makeVideo(
      path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - S04E06 - Color.mkv'),
    );

    const result = await service.scan({ dryRun: true });

    expect(result).toEqual({
      scanned: 1,
      registered: 1,
      skipped: 0,
      ambiguous: [],
      adopted: [],
      dryRun: true,
    });
    expect(await context.knex('episode_files').count({ total: '*' })).toEqual([{ total: 0 }]);
    // Not even the episode row is materialised: a dry run writes nothing at all.
    expect(await context.knex('episodes').count({ total: '*' })).toEqual([{ total: 0 }]);
  });

  it('materialises an episode row the metadata sync never created', async () => {
    const series = await addTokyoRevengers();
    await makeVideo(
      path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - S04E12 - Late.mkv'),
    );

    await service.scan();

    const episode = await fileOf(series, 4, 12);
    expect(episode?.hasFile).toBe(true);
    expect(episode?.file?.method).toBe('none');
  });

  it('scans an explicit root instead of LIBRARY_PATH', async () => {
    await addTokyoRevengers();
    const other = path.join(root, 'elsewhere');
    await makeVideo(path.join(other, 'Tokyo Revengers', 'Tokyo Revengers - S04E02 - Moved.mkv'));

    const result = await service.scan({ path: other, dryRun: true });

    expect(result.registered).toBe(1);
  });
});

describe('POST /api/v1/library/scan (T36)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [LibraryScanController],
      providers: [{ provide: LibraryScanService, useValue: service }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('answers the scan result for an empty body', async () => {
    await addTokyoRevengers();
    await makeVideo(
      path.join(root, 'Tokyo Revengers', 'Season 4', 'Tokyo Revengers - S04E06 - Color.mkv'),
    );

    const response = await request(app.getHttpServer()).post('/api/v1/library/scan').send({});

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      scanned: 1,
      registered: 1,
      skipped: 0,
      ambiguous: [],
      adopted: [],
      dryRun: false,
    });
  });

  it('accepts dryRun and an explicit path, and writes nothing', async () => {
    await addTokyoRevengers();
    const other = path.join(root, 'elsewhere');
    await makeVideo(path.join(other, 'Tokyo Revengers', 'Tokyo Revengers - S04E02 - Moved.mkv'));

    const response = await request(app.getHttpServer())
      .post('/api/v1/library/scan')
      .send({ dryRun: true, path: other });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ registered: 1, dryRun: true });
    expect(await context.knex('episode_files').count({ total: '*' })).toEqual([{ total: 0 }]);
  });

  it('rejects a body it cannot read with a stable code, never a 500', async () => {
    const wrongType = await request(app.getHttpServer())
      .post('/api/v1/library/scan')
      .send({ dryRun: 'yes' });
    const unknownKey = await request(app.getHttpServer())
      .post('/api/v1/library/scan')
      .send({ path: root, recursive: true });

    expect(wrongType.status).toBe(400);
    expect(wrongType.body).toEqual({ error: 'invalid_body' });
    expect(unknownKey.status).toBe(400);
    expect(unknownKey.body).toEqual({ error: 'invalid_body' });
  });

  it('answers 400 library_path_missing when the root cannot be read', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/library/scan')
      .send({ path: path.join(root, 'does-not-exist') });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'library_path_missing' });
  });
});
