import 'reflect-metadata';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { DATABASE_CONTEXT } from '../../src/db/nest.providers.js';
import type { DatabaseContext } from '../../src/db/index.js';
import { LibraryBootScanService } from '../../src/importer/library-boot-scan.service.js';
import { LibraryScanService } from '../../src/importer/library-scan.service.js';
import type { LibraryScanResult } from '../../src/importer/library-scan.service.js';
import { ANILIST_CLIENT } from '../../src/series/series.providers.js';
import type { AniListPort } from '../../src/series/series.providers.js';
import type { EpisodeDto, SeriesDto } from '../../src/series/series.dto.js';
import { createTestApp, startStubHub } from '../helpers.js';
import type { TestApp } from '../helpers.js';

/**
 * T91 — a stack pointed at a folder full of anime, booted with an empty database.
 *
 * The claim under test is the owner's report: after the api starts, the series and its episodes are
 * there **without a single `POST /api/v1/library/scan`**. The whole `AppModule` boots (same wiring
 * as `main.ts`), the only writes come from the boot, and the assertions read what the web reads —
 * `GET /api/v1/series` and `GET /api/v1/series/:id/episodes` — plus the rows themselves.
 *
 * The second spec is the boot-order guarantee: `/health` answers while a scan is still walking. It
 * uses a scan double that never finishes on its own, because a real folder is too fast to observe.
 */

const EPISODE_BYTES = 30 * 1024 * 1024;

const makeVideo = async (file: string): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '');
  await truncate(file, EPISODE_BYTES);
};

/** AniList that knows nothing: adoption degrades to the folder name, with no network. */
const ANILIST_OFFLINE: AniListPort = {
  getById: async () => null,
  search: async () => [],
  season: async () => [],
};

const EMPTY_RESULT: LibraryScanResult = {
  scanned: 0,
  registered: 0,
  skipped: 0,
  ambiguous: [],
  adopted: [],
  dryRun: false,
};

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'anime-boot-e2e-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('boot scan — end to end', () => {
  let app: TestApp['app'] | null = null;

  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it('adopts a library folder at boot, with no manual scan', async () => {
    // The real layout of the anime stack: one flat folder per show, the number in the file name.
    const revengers = path.join(root, 'Tokyo Revengers');
    const file04 = path.join(revengers, 'Tokyo Revengers - 04 [1080p].mkv');
    const file05 = path.join(revengers, 'Tokyo Revengers - 05 [1080p].mkv');
    const witch = path.join(root, 'Flying Witch', 'Flying Witch - 01 [1080p].mkv');
    await makeVideo(file04);
    await makeVideo(file05);
    await makeVideo(witch);

    ({ app } = await createTestApp({
      env: { LIBRARY_PATH: root, LIBRARY_SCAN_ON_BOOT: '1' },
      overrides: [{ provide: ANILIST_CLIENT, useValue: ANILIST_OFFLINE }],
    }));
    await app.get(LibraryBootScanService).start();

    // The list screen's own read: two series, both adopted from the folder names.
    const list = await request(app.getHttpServer()).get('/api/v1/series').expect(200);
    const series = list.body as SeriesDto[];
    expect(series.map((row) => row.titleRomaji).sort()).toEqual([
      'Flying Witch',
      'Tokyo Revengers',
    ]);

    // The episode list of each one carries the files that were on disk, with their real paths —
    // this is exactly what `▶ Assistir` needs to offer playback.
    const byTitle = new Map(series.map((row) => [row.titleRomaji, row]));
    const revengersRow = byTitle.get('Tokyo Revengers');
    const episodes = await request(app.getHttpServer())
      .get(`/api/v1/series/${revengersRow?.id ?? 0}/episodes`)
      .expect(200);
    const rows = episodes.body as EpisodeDto[];
    // The list also carries the synthetic rows the tracker infers; the two the boot found on disk
    // are the ones with a file, and each points at the real path — nothing was copied.
    const withFile = rows.filter((row) => row.hasFile);
    expect(withFile.map((row) => row.number)).toEqual([4, 5]);
    expect(withFile.map((row) => row.file?.path).sort()).toEqual([file04, file05].sort());

    const witchRow = byTitle.get('Flying Witch');
    const witchEpisodes = await request(app.getHttpServer())
      .get(`/api/v1/series/${witchRow?.id ?? 0}/episodes`)
      .expect(200);
    expect((witchEpisodes.body as EpisodeDto[])[0]).toMatchObject({ number: 1, hasFile: true });

    // And the database itself: one link per file, `method: 'none'` (nothing moved).
    const context = app.get<DatabaseContext>(DATABASE_CONTEXT);
    const stored = await context.episodes.listBySeries(revengersRow?.id ?? 0);
    expect(stored.map((episode) => episode.file?.method)).toEqual(['none', 'none']);
  });
});

describe('boot scan — the boot does not wait', () => {
  it('answers /health while the scan is still running', async () => {
    let release = (): void => undefined;
    const finished = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    let settled = false;
    const slowScan = {
      scan: async (): Promise<LibraryScanResult> => {
        started += 1;
        await finished;
        settled = true;
        return EMPTY_RESULT;
      },
    };

    const hub = await startStubHub();
    const { app } = await createTestApp({
      env: { LIBRARY_PATH: root, LIBRARY_SCAN_ON_BOOT: '1', HUB_URL: hub.url },
      overrides: [{ provide: LibraryScanService, useValue: slowScan }],
    });

    try {
      const startedAt = Date.now();
      const health = await request(app.getHttpServer()).get('/health').expect(200);
      const elapsedMs = Date.now() - startedAt;

      expect(health.body).toMatchObject({ status: 'ok', db: 'ok', hub: 'ok' });
      expect(elapsedMs).toBeLessThan(2_000);
      // The proof: the scan had started and had NOT finished when /health answered, so the route
      // was served by a process that was still walking the library.
      expect(started).toBe(1);
      expect(settled).toBe(false);
    } finally {
      release();
      await app.get(LibraryBootScanService).start();
      await app.close();
      await hub.close();
    }
  });
});
