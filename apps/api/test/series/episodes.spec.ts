import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedReleaseData } from '../../src/db/types.js';
import type { ReleaseSearchPort } from '../../src/releases/releases.providers.js';
import { RELEASES_SEARCH_PORT } from '../../src/releases/releases.providers.js';
import type { SeriesTestApp } from './helpers.js';
import { MISSING_FIELDS, YAGATE, createSeriesTestApp } from './helpers.js';

/**
 * T9.10 route acceptance: `GET /api/v1/series/:id`, `…/episodes` and `…/releases/coverage` all read
 * the same complete episode list, so an episode that exists only through its releases shows up in
 * both the detail screen and the coverage column — and coverage still never searches.
 *
 * The builder's own rules are unit-tested in `src/series/series.episodes.spec.ts`; here the real
 * `AppModule`, in-memory SQLite and the T2.1 AniList fixtures are used.
 */

const FETCHED_AT = '2026-10-30T03:00:00.000Z';

const parsedShape = (overrides: Partial<ParsedReleaseData> = {}): ParsedReleaseData =>
  ({
    resolution: '1080p',
    source: null,
    codec: null,
    audio: [],
    group: 'SubsPlease',
    season: 1,
    episodes: [1],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
    ...overrides,
  }) as ParsedReleaseData;

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
});

/** Boots the app and tracks the two fixture series: 1 = Yagate (13 episodes), 2 = no episode count. */
const boot = async (
  options: { playerEnabled?: boolean; playerUrl?: string } = {},
): Promise<SeriesTestApp> => {
  const app = await createSeriesTestApp(options);
  openApps.push(app);

  await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: YAGATE.anilistId })
    .expect(201);
  await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: MISSING_FIELDS.anilistId })
    .expect(201);

  return app;
};

/**
 * The title a seeded row is stored with (T19.1): every release must name its series, exactly like a
 * row the feed accepted — a generic title would be hidden by the identity gate on read.
 */
const SERIES_TITLE: Record<number, string> = {
  1: YAGATE.titleRomaji,
  2: MISSING_FIELDS.titleRomaji,
};

const seedRelease = async (
  app: SeriesTestApp,
  seriesId: number,
  episodes: number[],
  season: number | null = 1,
): Promise<void> => {
  await app.db.releases.upsertMany([
    {
      seriesId,
      indexer: 'nyaa',
      title: `[SubsPlease] ${SERIES_TITLE[seriesId] ?? 'release'} - ${episodes.join(',')} [1080p][PT-BR]`,
      guid: `seed:${seriesId}:${season ?? 'none'}:${episodes.join('-')}`,
      size: 1_000_000_000,
      seeders: 10,
      parsed: parsedShape({ season, episodes }),
      score: 68,
      verdict: 'accepted',
      fetchedAt: FETCHED_AT,
    },
  ]);
};

describe('GET /api/v1/series/:id and /:id/episodes — one complete list (T9.10)', () => {
  it('lists 13 real rows for the 13-episode series and agrees with the episodes route', async () => {
    const app = await boot();

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/1').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(detail.body.episodes).toHaveLength(13);
    expect(episodes.body).toHaveLength(13);
    expect(episodes.body).toEqual(detail.body.episodes);
    expect(
      (episodes.body as { synthetic: boolean }[]).every((episode) => episode.synthetic === false),
    ).toBe(true);
    expect(episodes.body[0]).toMatchObject({ seriesId: 1, season: 1, number: 1, hasFile: false });
    expect(episodes.body[0].id).toEqual(expect.any(Number));
  });

  it('answers [] for a series whose AniList entry has no episode count', async () => {
    const app = await boot();

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/2').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/2/episodes')
      .expect(200);

    expect(detail.body.episodes).toEqual([]);
    expect(episodes.body).toEqual([]);
    expect(episodes.headers['x-total-count']).toBe('0');
  });

  it('adds a synthetic row for a release that names an episode with no persisted row', async () => {
    const app = await boot();
    await seedRelease(app, 2, [1]);

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/2').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/2/episodes?season=1')
      .expect(200);

    const expected = [
      {
        id: null,
        seriesId: 2,
        season: 1,
        number: 1,
        title: null,
        airDate: null,
        monitored: true,
        hasFile: false,
        watched: false,
        file: null,
        status: 'ready',
        // T26.1: no date and no announced next episode is an unknown date, never "aired".
        aired: false,
        download: null,
        pack: null,
        synthetic: true,
        progress: null,
        thumbUrl: null,
        // T47: no file and no player verdict — the derived "sem arquivo" state.
        playback: { state: 'no_file', reason: null },
      },
    ];
    expect(detail.body.episodes).toEqual(expected);
    expect(episodes.body).toEqual(expected);
    expect(episodes.headers['x-total-count']).toBe('1');
  });

  it('PATCHes the watched marker and the next list read carries it (T45)', async () => {
    const app = await boot();

    const marked = await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/1')
      .send({ watched: true })
      .expect(200);
    expect(marked.body).toMatchObject({ number: 1, watched: true, hasFile: false });

    const list = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);
    expect(list.body[0]).toMatchObject({ number: 1, watched: true });

    const unmarked = await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/1')
      .send({ watched: false })
      .expect(200);
    expect(unmarked.body).toMatchObject({ number: 1, watched: false });

    const invalid = await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/1')
      .send({ watched: 'yes' })
      .expect(400);
    expect(invalid.body.message).toBe('watched must be a boolean');
  });

  it('keeps the 13-episode series at 13 when a release names E14', async () => {
    const app = await boot();
    await seedRelease(app, 1, [14]);

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/1').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(detail.body.episodes).toHaveLength(13);
    expect(episodes.body).toHaveLength(13);
    expect((episodes.body as { number: number }[]).map((episode) => episode.number)).toEqual(
      Array.from({ length: 13 }, (_unused, index) => index + 1),
    );
  });

  it('keeps the 404 for an unknown series on both routes', async () => {
    const app = await boot();

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/424242').expect(404);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/424242/episodes')
      .expect(404);

    expect(detail.body).toEqual({ error: 'not_found' });
    expect(episodes.body).toEqual({ error: 'not_found' });
  });
});

describe('GET /api/v1/series/:id/releases/coverage — same complete list (T9.10)', () => {
  it('reports a synthetic episode with its releaseCount and never searches', async () => {
    const app = await boot();
    await seedRelease(app, 2, [1]);

    const search = app.app.get<ReleaseSearchPort>(RELEASES_SEARCH_PORT);
    const searchSpy = vi.spyOn(search, 'search');

    const response = await request(app.app.getHttpServer())
      .get('/api/v1/series/2/releases/coverage?season=1')
      .expect(200);

    // T18.7: coverage runs the running rule, so the score it counts is the feed's own live price —
    // the seeded `68` belongs to no rule. The series-level feed read answers from the same rows and
    // the same context, which is exactly the agreement requirement 2 asks for.
    const feed = await request(app.app.getHttpServer())
      .get('/api/v1/series/2/releases?refresh=false')
      .expect(200);
    const [priced] = feed.body as { score: number }[];
    expect(priced).toBeDefined();

    expect(response.body).toEqual({
      seriesId: 2,
      season: 1,
      episodes: [
        { episode: 1, releaseCount: 1, acceptedCount: 1, bestScore: priced?.score, hasFile: false },
      ],
      packs: 0,
      unnumbered: 0,
    });
    expect(searchSpy).not.toHaveBeenCalled();
  });

  it('drops an E14 release above the 13-episode total from coverage', async () => {
    const app = await boot();
    await seedRelease(app, 1, [14]);

    const response = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/releases/coverage?season=1')
      .expect(200);

    expect(response.body.episodes).toHaveLength(13);
    expect(
      (response.body.episodes as { episode: number }[]).some((episode) => episode.episode === 14),
    ).toBe(false);
  });

  it('keeps the 404 for an unknown series', async () => {
    const app = await boot();

    const response = await request(app.app.getHttpServer())
      .get('/api/v1/series/424242/releases/coverage?season=1')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});

const seedDownload = async (
  app: SeriesTestApp,
  seriesId: number,
  episodes: number[],
  state: 'queued' | 'published' | 'downloading' | 'importing' | 'imported' | 'failed' | 'cancelled',
  options: { season?: number; publishedAt?: string | null } = {},
): Promise<{ queueItemId: string; releaseId: number }> => {
  const season = options.season ?? 1;
  const [release] = await app.db.releases.upsertMany([
    {
      seriesId,
      indexer: 'nyaa',
      title: `[SubsPlease] pack - ${episodes.join(',')} [1080p][PT-BR]`,
      guid: `download:${seriesId}:${episodes.join('-')}:${state}`,
      infoHash: '0123456789abcdef0123456789abcdef01234567',
      size: 2_000_000_000,
      seeders: 18,
      category: '1_2',
      parsed: parsedShape({ season, episodes }),
      score: 87,
      verdict: 'accepted',
      publishedAt: options.publishedAt ?? '2025-07-26T20:18:52.000Z',
      fetchedAt: FETCHED_AT,
    },
  ]);
  if (release === undefined) throw new Error('release seed failed');
  const item = await app.db.queue.create({
    seriesId,
    releaseId: release.id,
    season,
    episodes,
    state,
  });
  return { queueItemId: item.id, releaseId: release.id };
};

describe('GET /api/v1/series/:id/episodes — status and air dates (T9.17)', () => {
  it('reports imported for a file, the AniList date, and the download route payload', async () => {
    // Spec 58 / M-4: a ready verdict is only advertised with playback configured.
    const app = await boot({ playerEnabled: true, playerUrl: 'https://player.example' });
    const { queueItemId } = await seedDownload(app, 1, [1], 'imported');

    const rows = await app.db.episodes.listBySeries(1);
    const first = rows.find((row) => row.number === 1);
    if (first === undefined) throw new Error('episode 1 was not materialised');
    const directory = join(app.libraryPath, YAGATE.titleRomaji);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'E01.mkv');
    writeFileSync(path, 'video');
    const metadata = statSync(path);
    const file = await app.db.episodes.saveFile({
      episodeId: first.id,
      path,
      size: metadata.size,
      quality: '1080p',
      playback: {
        state: 'ready',
        reason: null,
        path,
        size: metadata.size,
        mtimeMs: metadata.mtimeMs,
      },
    });
    await app.db.episodes.setHasFile(first.id, true);

    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(episodes.body[0]).toMatchObject({
      number: 1,
      airDate: '2018-10-05T15:30:00.000Z',
      status: 'imported',
      pack: null,
    });
    expect(episodes.body[1]).toMatchObject({ number: 2, status: 'ready' });

    const download = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes/1/1/download')
      .expect(200);

    expect(download.body).toMatchObject({
      queueItemId,
      state: 'imported',
      pack: false,
      season: 1,
      episodes: [1],
      torrent: {
        indexer: 'nyaa',
        infoHash: '0123456789abcdef0123456789abcdef01234567',
        size: 2_000_000_000,
        seeders: 18,
        publishedAt: '2025-07-26T20:18:52.000Z',
        verdict: 'accepted',
      },
      file: { id: file.id, path, size: metadata.size },
    });
    expect(download.body.transitions).toHaveLength(1);
    expect(download.body.transitions[0]).toMatchObject({ from: null, to: 'imported' });

    const missing = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes/1/9/download')
      .expect(404);
    expect(missing.body).toEqual({ error: 'no_download' });
  });

  it('marks an active pack as downloading with the position inside the pack', async () => {
    const app = await boot();
    const { queueItemId } = await seedDownload(app, 1, [1, 2, 3], 'downloading');

    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(episodes.body[0]).toMatchObject({
      status: 'downloading',
      pack: { position: 1, total: 3 },
    });
    expect(episodes.body[1]).toMatchObject({
      status: 'downloading',
      pack: { position: 2, total: 3 },
    });
    expect(episodes.body[3]).toMatchObject({ status: 'ready', pack: null });

    const download = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes/1/2/download')
      .expect(200);
    expect(download.body).toMatchObject({
      queueItemId,
      state: 'downloading',
      pack: true,
      episodes: [1, 2, 3],
    });
  });

  it('answers torrent: null when the covering queue row has no release', async () => {
    const app = await boot();
    const item = await app.db.queue.create({
      seriesId: 1,
      releaseId: null,
      season: 1,
      episodes: [4],
      state: 'importing',
    });

    const download = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes/1/4/download')
      .expect(200);

    expect(download.body).toMatchObject({
      queueItemId: item.id,
      state: 'importing',
      torrent: null,
      file: null,
    });
  });

  it('returns the rows with airDate null when AniList is unavailable', async () => {
    const app = await boot();
    app.anilist.failingIds.add(YAGATE.anilistId);

    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(episodes.body).toHaveLength(13);
    expect(
      (episodes.body as { airDate: string | null }[]).every((row) => row.airDate === null),
    ).toBe(true);
  });
});
