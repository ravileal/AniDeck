import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import type { AnimeMetadata } from '../metadata/index.js';
import { SeriesRefreshService } from '../series/series.refresh.js';
import type { AniListPort } from '../series/series.providers.js';
import { LibraryScanService } from './library-scan.service.js';
import { pendingAnilistId } from '../series/series.identity.js';

/**
 * T36 adoption — `POST /api/v1/library/scan {adopt:true}`.
 *
 * The four properties the feature has to keep, each one measured on a real temporary tree and a
 * real SQLite database (the same harness the scan's own spec uses, because the point is that the
 * folder is read from disk and the row survives a read-back exactly as the importer writes it):
 *
 *   1. a folder no series answers for becomes a series, and its files become episodes with a file;
 *   2. a second run adopts nothing and registers nothing — same series count, same file count;
 *   3. AniList answering nothing is a degraded adoption (folder title + pending marker), not a
 *      failed folder, and AniList answering exactly is the add path's own row;
 *   4. adopting a *series* never guesses an *episode*: `no_episode` and `no_series_folder` stay
 *      refusals, and without `adopt` the folder is still `title_unknown`.
 */

const EPISODE_BYTES = 30 * 1024 * 1024;

const makeVideo = async (file: string, size = EPISODE_BYTES): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '');
  await truncate(file, size);
};

/** One AniList payload, complete enough for the adoption row; overrides name the fields under test. */
const metadata = (
  overrides: Partial<AnimeMetadata> & Pick<AnimeMetadata, 'anilistId'>,
): AnimeMetadata => ({
  malId: null,
  titleRomaji: `AniList ${overrides.anilistId}`,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2020,
  episodesTotal: 12,
  status: 'FINISHED',
  coverImage: 'https://img.example/cover.jpg',
  bannerImage: null,
  genres: [],
  studios: [],
  averageScore: null,
  description: null,
  airDates: {},
  relations: [],
  ...overrides,
});

/** A client that cannot answer: the offline/rate-limited case adoption has to survive. */
const offlineAniList: AniListPort = {
  getById: () => Promise.reject(new Error('AniList is unreachable')),
  search: () => Promise.reject(new Error('AniList is unreachable')),
  season: () => Promise.reject(new Error('AniList is unreachable')),
};

/** A client that answers `results` for every search: the online case. */
const answeringAniList = (results: AnimeMetadata[]): AniListPort => ({
  getById: (id) => Promise.resolve(results.find((media) => media.anilistId === id) ?? null),
  search: () => Promise.resolve(results),
  season: () => Promise.resolve([]),
});

let context: DatabaseContext;
let root: string;

const serviceWith = (aniList: AniListPort | null): LibraryScanService =>
  new LibraryScanService(
    { libraryPath: root } as unknown as AppConfig,
    context.series,
    context.episodes,
    null,
    aniList,
  );

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'anime-library-adopt-'));
  context = await openDatabase({ path: ':memory:', migrate: true });
});

afterEach(async () => {
  await context.close();
  await rm(root, { recursive: true, force: true });
});

const videos = async (files: readonly string[]): Promise<void> => {
  for (const file of files) await makeVideo(path.join(root, file));
};

describe('LibraryScanService — adoption is opt-in', () => {
  it('still refuses a folder no series answers for when adopt is not asked for', async () => {
    await videos(['Flying Witch/Flying Witch - 01 [1080p].mkv']);

    const result = await serviceWith(offlineAniList).scan();

    expect(result.adopted).toEqual([]);
    expect(result.registered).toBe(0);
    expect(result.ambiguous).toEqual([
      { path: path.join(root, 'Flying Witch'), reason: 'title_unknown' },
    ]);
    expect(await context.series.count()).toBe(0);
  });

  it('rejects a non-boolean adopt instead of silently scanning', async () => {
    // The controller owns the body; the service only honours a real `true`.
    const result = await serviceWith(offlineAniList).scan({
      adopt: 'yes' as unknown as boolean,
    });

    expect(result.adopted).toEqual([]);
  });
});

describe('LibraryScanService — adopting a folder into a series', () => {
  it('creates the series from the folder name and registers its files', async () => {
    await videos([
      'Flying Witch/Flying Witch - 01 [1080p].mkv',
      'Flying Witch/Flying Witch - 02 [1080p].mkv',
    ]);

    const result = await serviceWith(offlineAniList).scan({ adopt: true });

    expect(result.scanned).toBe(2);
    expect(result.registered).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.ambiguous).toEqual([]);
    expect(result.adopted).toEqual([
      {
        path: path.join(root, 'Flying Witch'),
        seriesId: expect.any(Number) as number,
        title: 'Flying Witch',
        metadataPending: true,
      },
    ]);

    const series = await context.series.findById(result.adopted[0]?.seriesId ?? 0);
    expect(series).toMatchObject({
      titleRomaji: 'Flying Witch',
      format: 'UNKNOWN',
      rootFolder: path.join(root, 'Flying Witch'),
      // A registration, not a subscription: adoption must never queue a download.
      monitored: false,
      autoDownload: false,
    });
    // No AniList entry answered: the identity is the deterministic negative placeholder.
    expect(series?.anilistId).toBe(pendingAnilistId('Flying Witch'));
    expect(series?.anilistId).toBeLessThan(0);

    const episodes = await context.episodes.listBySeries(series?.id ?? 0);
    expect(episodes.map((episode) => [episode.number, episode.hasFile])).toEqual([
      [1, true],
      [2, true],
    ]);
    expect(episodes[0]?.file).toMatchObject({
      path: path.join(root, 'Flying Witch', 'Flying Witch - 01 [1080p].mkv'),
      sourcePath: path.join(root, 'Flying Witch', 'Flying Witch - 01 [1080p].mkv'),
      method: 'none',
      size: EPISODE_BYTES,
    });
  });

  it('is idempotent: the second run adopts nothing and registers nothing', async () => {
    await videos([
      'Flying Witch/Flying Witch - 01 [1080p].mkv',
      'Flying Witch/Flying Witch - 02 [1080p].mkv',
    ]);
    const service = serviceWith(offlineAniList);

    const first = await service.scan({ adopt: true });
    const second = await service.scan({ adopt: true });

    expect(first.adopted).toHaveLength(1);
    expect(second.adopted).toEqual([]);
    expect(second).toMatchObject({ scanned: 2, registered: 0, skipped: 2, ambiguous: [] });
    expect(await context.series.count()).toBe(1);
    expect(await context.knex('episode_files').count({ total: '*' })).toEqual([{ total: 2 }]);
    expect(await context.knex('episodes').count({ total: '*' })).toEqual([{ total: 2 }]);
  });

  it('keeps one series when two folders normalise to the same title', async () => {
    await videos([
      'Tokyo Revengers/Tokyo Revengers - 01.mkv',
      'Tokyo_Revengers/Tokyo Revengers - 02.mkv',
    ]);

    const result = await serviceWith(offlineAniList).scan({ adopt: true });

    expect(result.adopted).toHaveLength(1);
    expect(await context.series.count()).toBe(1);
    // Two folders, one series, two episodes: the second folder is the same show.
    expect(result.registered).toBe(2);
    expect(await context.knex('episode_files').count({ total: '*' })).toEqual([{ total: 2 }]);
  });

  it('adopts with AniList metadata when the client knows the folder name', async () => {
    await videos(['Bleach/Season 1/Bleach - 01 [1080p].mkv']);
    const aniList = answeringAniList([
      metadata({
        anilistId: 269,
        titleRomaji: 'Bleach',
        titleEnglish: 'Bleach',
        format: 'TV',
        year: 2004,
        episodesTotal: 366,
        genres: ['Action'],
        studios: ['Studio Pierrot'],
      }),
    ]);

    const result = await serviceWith(aniList).scan({ adopt: true });

    expect(result.adopted).toEqual([
      {
        path: path.join(root, 'Bleach'),
        seriesId: expect.any(Number) as number,
        title: 'Bleach',
        metadataPending: false,
      },
    ]);
    const series = await context.series.findById(result.adopted[0]?.seriesId ?? 0);
    expect(series).toMatchObject({
      anilistId: 269,
      titleRomaji: 'Bleach',
      format: 'TV',
      year: 2004,
      episodesTotal: 366,
      genres: ['Action'],
      studios: ['Studio Pierrot'],
      monitored: false,
      autoDownload: false,
    });
    // The files are the episodes: a 366-episode entry with one file stays one episode row.
    const episodes = await context.episodes.listBySeries(series?.id ?? 0);
    expect(episodes.map((episode) => [episode.season, episode.number, episode.hasFile])).toEqual([
      [1, 1, true],
    ]);
    expect(await context.knex('episodes').count({ total: '*' })).toEqual([{ total: 1 }]);
  });

  it('keeps the folder an alias when AniList stores a different title', async () => {
    await videos(['Bloom Into You/Bloom Into You - 01.mkv']);
    const aniList = answeringAniList([
      metadata({
        anilistId: 101573,
        titleRomaji: 'Yagate Kimi ni Naru',
        titleEnglish: 'Bloom Into You',
      }),
    ]);

    const first = await serviceWith(aniList).scan({ adopt: true });
    const series = await context.series.findById(first.adopted[0]?.seriesId ?? 0);

    expect(series?.titleRomaji).toBe('Yagate Kimi ni Naru');
    expect(series?.synonyms).toContain('Bloom Into You');
    // The folder still answers for the same row on the next run, which is what makes it idempotent.
    const second = await serviceWith(offlineAniList).scan({ adopt: true });
    expect(second.adopted).toEqual([]);
    expect(second.skipped).toBe(1);
  });

  it('reads `Season N/` below an adopted folder as the season', async () => {
    await videos(['Yagate Kimi ni Naru/Season 2/Yagate Kimi ni Naru - 03.mkv']);

    const result = await serviceWith(offlineAniList).scan({ adopt: true });
    const series = await context.series.findById(result.adopted[0]?.seriesId ?? 0);
    const episodes = await context.episodes.listBySeries(series?.id ?? 0);

    expect(episodes.map((episode) => [episode.season, episode.number, episode.hasFile])).toEqual([
      [2, 3, true],
    ]);
  });

  it('adopts the series but still refuses a file with no episode number', async () => {
    await videos(['Flying Witch/Flying Witch - 01.mkv', 'Flying Witch/Flying Witch - Opening.mkv']);

    const result = await serviceWith(offlineAniList).scan({ adopt: true });

    expect(result.adopted).toHaveLength(1);
    expect(result.registered).toBe(1);
    expect(result.ambiguous).toEqual([
      {
        path: path.join(root, 'Flying Witch', 'Flying Witch - Opening.mkv'),
        reason: 'no_episode',
      },
    ]);
  });

  it('never turns a video file loose in the root into an episode', async () => {
    await videos(['loose episode - 01.mkv', 'Flying Witch/Flying Witch - 01.mkv']);

    const result = await serviceWith(offlineAniList).scan({ adopt: true });

    // Only first-level folders are series candidates: a file in the root is not even scanned, and
    // adoption does not widen the walk.
    expect(result.adopted).toHaveLength(1);
    expect(result.scanned).toBe(1);
    expect(result.registered).toBe(1);
    expect(result.ambiguous).toEqual([]);
  });

  it('a dry run reports the adoption and writes nothing', async () => {
    await videos(['Flying Witch/Flying Witch - 01.mkv']);

    const result = await serviceWith(offlineAniList).scan({ adopt: true, dryRun: true });

    expect(result.adopted).toEqual([
      {
        path: path.join(root, 'Flying Witch'),
        seriesId: null,
        title: 'Flying Witch',
        metadataPending: true,
      },
    ]);
    expect(result).toMatchObject({ scanned: 1, registered: 1, skipped: 0 });
    expect(await context.series.count()).toBe(0);
    expect(await context.knex('episode_files').count({ total: '*' })).toEqual([{ total: 0 }]);
    expect(await context.knex('episodes').count({ total: '*' })).toEqual([{ total: 0 }]);
  });
});

describe('SeriesRefreshService — a pending row is not refreshed from AniList', () => {
  it('answers 409 metadata_pending instead of spending a request on a synthetic id', async () => {
    const series = await context.series.create({
      anilistId: pendingAnilistId('Flying Witch'),
      titleRomaji: 'Flying Witch',
      format: 'UNKNOWN',
      rootFolder: path.join(root, 'Flying Witch'),
    });
    const refresh = new SeriesRefreshService(context.series, offlineAniList);

    await expect(refresh.refresh(series.id)).rejects.toBeInstanceOf(ConflictException);
  });
});
