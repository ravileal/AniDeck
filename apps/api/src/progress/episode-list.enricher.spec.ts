import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import type { Episode } from '../db/types.js';
import { libraryRef } from '../player/library-file.js';
import { PlayerUnreachableError } from '../player/player.port.js';
import type { PlayerPort, PlayerTorrent } from '../player/player.port.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { toEpisodeDto } from '../series/series.mapper.js';
import { EpisodeListEnricher } from './episode-list.enricher.js';
import { PACK944_FILES } from './pack944.fixture.js';

/**
 * T37 F5 — `progress` and `thumbUrl` on the episode list.
 *
 * A real in-memory database (the migration, the repository and the derivation) plus a fake player:
 * what is pinned here is that the two facts reach every row of the list, that the thumbnail is the
 * player route of the *right* source (torrent while downloading, library file once imported), and
 * that a player which is off or down costs a thumbnail instead of the answer.
 */

class FakePlayer implements PlayerPort {
  torrents: PlayerTorrent[] = [];
  failWith: Error | null = null;
  calls = 0;

  async listTorrents(): Promise<PlayerTorrent[]> {
    this.calls += 1;
    if (this.failWith !== null) throw this.failWith;
    return this.torrents;
  }

  async addTorrent(): Promise<never> {
    throw new Error('the enricher never hands a magnet to the player');
  }

  async subtitleInfo(): Promise<never> {
    throw new Error('the enricher never probes a subtitle track');
  }

  async localSubtitleInfo(): Promise<never> {
    throw new Error('the enricher never probes a library file');
  }

  async enableLiveTranslation(): Promise<null> {
    throw new Error('the enricher never enables a translation');
  }

  /** T52: the enricher never stops a session; the delete flow does. */
  async stopLibrarySession(): Promise<never> {
    throw new Error('the enricher never stops a session');
  }

  /** Spec 49: the enricher never purges a torrent index; the delete flow does. */
  async purgeTorrentIndex(): Promise<never> {
    throw new Error('the enricher never purges a torrent index');
  }
}

const library = mkdtempSync(join(tmpdir(), 'anideck-enricher-'));
let context: DatabaseContext;
let player: FakePlayer;
let config: AppConfig;

const buildConfig = (overrides: Record<string, string> = {}): AppConfig =>
  loadConfig({
    DB_PATH: ':memory:',
    LIBRARY_PATH: library,
    WEB_DIST: '/tmp/none',
    HUB_URL: 'http://127.0.0.1:8095',
    PLAYER_ENABLED: '1',
    PLAYER_URL: 'http://player.test:8498',
    PLAYER_TOKEN: 'tok',
    ...overrides,
  });

beforeEach(async () => {
  context = await openDatabase({ path: ':memory:', migrate: true });
  player = new FakePlayer();
  config = buildConfig();
});

afterEach(async () => {
  await context.close();
  rmSync(library, { recursive: true, force: true });
});

const seed = async (libraryFile: string | null): Promise<{ seriesId: number; rows: Episode[] }> => {
  const series = await context.series.create({
    anilistId: 101,
    titleRomaji: 'Show',
    format: 'TV',
    rootFolder: join(library, 'Show'),
    episodesTotal: 2,
  });
  const rows = await context.episodes.createMany(series.id, [
    { season: 1, number: 1 },
    { season: 1, number: 2 },
  ]);
  const first = rows[0];
  if (first === undefined) throw new Error('the seed must create two episodes');

  if (libraryFile !== null) {
    await context.episodes.saveFile({
      episodeId: first.id,
      path: libraryFile,
      sourcePath: 'Show - 01.mkv',
      size: 10,
    });
    await context.episodes.setHasFile(first.id, true);
  }
  return { seriesId: series.id, rows: await context.episodes.listBySeries(series.id) };
};

const dto = (episode: Episode, download: EpisodeDto['download'] = null): EpisodeDto =>
  toEpisodeDto(episode, { download });

const enricher = (configOverride: AppConfig = config): EpisodeListEnricher =>
  new EpisodeListEnricher(context.progress, context.episodes, player, configOverride);

type DownloadState = NonNullable<EpisodeDto['download']>['state'];

/** Spec 52 fixtures: the covering download as the DTO spells it (paused rows keep their state). */
const downloadDto = (
  state: DownloadState,
  queueItemId = 'q-1',
  infoHash: string | null = 'hash123',
): NonNullable<EpisodeDto['download']> => ({
  queueItemId,
  state,
  infoHash,
  phase: state === 'published' ? 'queued' : state,
  prepareError: null,
  lastError: null,
  jumpedAt: null,
});

const playerTorrentWithShowFiles: PlayerTorrent = {
  hash: 'hash123',
  name: 'Show S01',
  percentDone: 0.4,
  files: [
    { index: 0, name: 'Show - 01.mkv', length: 700, bytesCompleted: 100 },
    { index: 1, name: 'Show - 02.mkv', length: 900, bytesCompleted: 200 },
  ],
};

describe('EpisodeListEnricher', () => {
  it('carries the stored progress and derives watched from the 15% rule', async () => {
    const { seriesId, rows } = await seed(null);
    const first = rows[0];
    if (first === undefined) throw new Error('missing row');
    await context.progress.upsert({
      episodeId: first.id,
      positionSeconds: 900,
      durationSeconds: 1000,
    });

    // Spec 52: progress is shown only with a live source — here the covering download is still
    // downloading (watch-while-downloading), so the stored row legitimately answers.
    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row, index) => dto(row, index === 0 ? downloadDto('downloading') : null)),
    );

    expect(enriched[0]?.progress).toEqual({
      positionSeconds: 900,
      durationSeconds: 1000,
      watched: true,
    });
    expect(enriched[1]?.progress).toBeNull();
    // The same verdict answers the row's watched icon (T45), with no second rule.
    expect(enriched[0]?.watched).toBe(true);
    expect(enriched[1]?.watched).toBe(false);
  });

  it('keeps the user marker as watched without any progress (T45)', async () => {
    const { seriesId, rows } = await seed(null);
    const first = rows[0];
    if (first === undefined) throw new Error('missing row');
    await context.episodes.setWatched(first.id, true);
    const marked = await context.episodes.listBySeries(seriesId);

    const enriched = await enricher().enrich(
      seriesId,
      marked.map((row) => dto(row)),
    );

    expect(enriched[0]?.progress).toBeNull();
    expect(enriched[0]?.watched).toBe(true);
  });

  it('points the thumbnail at the library file, at 10% of the known duration', async () => {
    mkdirSync(join(library, 'Show'), { recursive: true });
    const file = join(library, 'Show', 'EP01.mkv');
    writeFileSync(file, 'x');
    const { seriesId, rows } = await seed(file);
    const first = rows[0];
    if (first === undefined) throw new Error('missing row');
    await context.progress.upsert({
      episodeId: first.id,
      positionSeconds: 10,
      durationSeconds: 1440,
    });

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row) =>
        dto(row, {
          queueItemId: 'q-1',
          state: 'imported',
          infoHash: null,
          phase: 'imported',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        }),
      ),
    );

    // Spec 49 D5: the library thumb carries the episode_files.id as cache-bust.
    expect(enriched[0]?.thumbUrl).toBe(
      `http://player.test:8498/thumb/local/${libraryRef(file)}?token=tok&t=144&v=${first.file?.id}`,
    );
  });

  it('reimport with a new file id changes the thumbUrl cache-bust (spec 49 D5)', async () => {
    mkdirSync(join(library, 'Show'), { recursive: true });
    const file = join(library, 'Show', 'EP01.mkv');
    writeFileSync(file, 'x');
    const { seriesId, rows } = await seed(file);
    const first = rows[0];
    if (first === undefined || first.file === null) throw new Error('missing file row');
    const firstId = first.file.id;

    const beforeImport = await enricher().enrich(
      seriesId,
      rows.map((row) => dto(row)),
    );
    expect(beforeImport[0]?.thumbUrl).toContain(`v=${firstId}`);

    await context.episodes.removeFile(first.id);
    await context.episodes.saveFile({
      episodeId: first.id,
      path: file,
      sourcePath: 'Show - 01.mkv',
      size: 10,
    });
    await context.episodes.setHasFile(first.id, true);
    const reimported = await context.episodes.listBySeries(seriesId);
    const secondId = reimported[0]?.file?.id;
    expect(secondId).toBeDefined();
    expect(secondId).not.toBe(firstId);

    const afterImport = await enricher().enrich(
      seriesId,
      reimported.map((row) => dto(row)),
    );
    expect(afterImport[0]?.thumbUrl).toContain(`v=${secondId}`);
    expect(afterImport[0]?.thumbUrl).not.toBe(beforeImport[0]?.thumbUrl);
  });

  it('points the thumbnail at the torrent while the player carries it', async () => {
    // A file row whose path is not on disk any more: `source_path` still names the file inside the
    // torrent, and the library check refuses to emit a URL for a file nobody can read.
    const { seriesId, rows } = await seed(join(library, 'Show', 'EP01.mkv'));
    const first = rows[0];
    if (first === undefined) throw new Error('missing row');
    player.torrents = [
      {
        hash: 'hash123',
        name: 'Show S01',
        percentDone: 0.4,
        files: [
          { index: 0, name: 'Show - 01.mkv', length: 700, bytesCompleted: 100 },
          { index: 1, name: 'Show - 02.mkv', length: 900, bytesCompleted: 200 },
        ],
      },
    ];

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row, index) =>
        dto(row, {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: index === 0 ? 'HASH123' : 'other',
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        }),
      ),
    );

    // Duration unknown (no progress row) → the contract's 30 s fallback; the index comes from the
    // torrent path the row knows (`Show - 01.mkv`), not from the largest video. Spec 52: the torrent
    // thumb is versioned per download cycle by the covering row's id (`q-1`), superseding the spec
    // 49 episode_files.id version the torrent source used to borrow.
    expect(first.file?.id).toBeDefined();
    expect(enriched[0]?.thumbUrl).toBe(
      'http://player.test:8498/thumb/hash123/0?token=tok&t=30&v=q-1',
    );
    // The second episode names a torrent the player does not carry and has no file: nothing to show.
    expect(enriched[1]?.thumbUrl).toBeNull();
  });

  it('names the asked episode file in the pack944 fixture, not the largest (checklist C13)', async () => {
    // Sem arquivo importado (seed null): nao ha source_path, e a thumb de cada episodio tem de
    // sair do arquivo que o numero do episodio nomeia no pack — nunca do maior (indice 59/ep. 60).
    const { seriesId, rows } = await seed(null);
    player.torrents = [
      {
        hash: 'hash123',
        name: 'Fullmetal pack944',
        percentDone: 0.4,
        files: PACK944_FILES.map((file) => ({ ...file, bytesCompleted: 0 })),
      },
    ];

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row) =>
        dto(row, {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: 'HASH123',
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        }),
      ),
    );

    expect(enriched[0]?.thumbUrl).toBe(
      'http://player.test:8498/thumb/hash123/0?token=tok&t=30&v=q-1',
    );
    expect(enriched[1]?.thumbUrl).toBe(
      'http://player.test:8498/thumb/hash123/1?token=tok&t=30&v=q-1',
    );
    // Spec 52: with no episode_files row the torrent thumb is still versioned — by the covering
    // download's id — instead of going unversioned as under the spec 49 compat rule.
    expect(enriched[0]?.thumbUrl).toContain('&v=q-1');
  });

  it('answers null when the episode has nothing playable', async () => {
    const { seriesId, rows } = await seed(null);
    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row) => dto(row)),
    );
    expect(enriched.map((episode) => episode.thumbUrl)).toEqual([null, null]);
    // No infohash anywhere: the player is never called at all.
    expect(player.calls).toBe(0);
  });

  it('survives an unreachable player: the list still answers, without torrent thumbnails', async () => {
    const { seriesId, rows } = await seed(null);
    player.failWith = new PlayerUnreachableError('down');

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row) =>
        dto(row, {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: 'hash123',
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        }),
      ),
    );

    expect(enriched).toHaveLength(2);
    expect(enriched.map((episode) => episode.thumbUrl)).toEqual([null, null]);
  });

  it('does not ask the player when the feature is off or the public URL is unset', async () => {
    const { seriesId, rows } = await seed(null);
    const downloads: EpisodeDto['download'] = {
      queueItemId: 'q-1',
      state: 'downloading',
      infoHash: 'hash123',
      phase: 'downloading',
      prepareError: null,
      lastError: null,
      jumpedAt: null,
    };

    await enricher(buildConfig({ PLAYER_ENABLED: '0' })).enrich(
      seriesId,
      rows.map((row) => dto(row, downloads)),
    );
    await enricher(buildConfig({ PLAYER_URL: '' })).enrich(
      seriesId,
      rows.map((row) => dto(row, downloads)),
    );

    expect(player.calls).toBe(0);
  });

  it('prefers the torrent over the library file when both could name a frame', async () => {
    // The table's first row: the torrent the player is serving now wins over the file on disk.
    mkdirSync(join(library, 'Show'), { recursive: true });
    const file = join(library, 'Show', 'EP01.mkv');
    writeFileSync(file, 'x');
    const { seriesId, rows } = await seed(file);
    player.torrents = [
      {
        hash: 'hash123',
        name: 'Show S01',
        percentDone: 0.4,
        files: [{ index: 2, name: 'Show - 01.mkv', length: 700, bytesCompleted: 100 }],
      },
    ];

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row, index) =>
        dto(row, {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: index === 0 ? 'hash123' : null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        }),
      ),
    );

    // Spec 52: the winning torrent source versions by its download cycle (`q-1`), not the file id.
    expect(enriched[0]?.thumbUrl).toBe(
      'http://player.test:8498/thumb/hash123/2?token=tok&t=30&v=q-1',
    );
  });

  it('falls back to the library file when the player torrent names no video', async () => {
    // The table's second row: a torrent the player carries without a playable file is skipped.
    mkdirSync(join(library, 'Show'), { recursive: true });
    const file = join(library, 'Show', 'EP01.mkv');
    writeFileSync(file, 'x');
    const { seriesId, rows } = await seed(file);
    player.torrents = [
      {
        hash: 'hash123',
        name: 'Show S01',
        percentDone: 0.4,
        files: [{ index: 0, name: 'Show - 01.srt', length: 10, bytesCompleted: 10 }],
      },
    ];

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row, index) =>
        dto(row, {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: index === 0 ? 'hash123' : null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        }),
      ),
    );

    expect(enriched[0]?.thumbUrl).toBe(
      `http://player.test:8498/thumb/local/${libraryRef(file)}?token=tok&t=30&v=${rows[0]?.file?.id}`,
    );
  });

  // Spec 52 — thumb e progresso só com fonte viva: download morto sem arquivo publica resíduo.

  it.each(['cancelled', 'failed', 'swapped'] as const)(
    'spec52 G1: %s download without a file shows neither torrent thumb nor stored progress',
    async (state) => {
      const { seriesId, rows } = await seed(null);
      const first = rows[0];
      if (first === undefined) throw new Error('missing row');
      await context.progress.upsert({
        episodeId: first.id,
        positionSeconds: 900,
        durationSeconds: 1000,
      });
      player.torrents = [playerTorrentWithShowFiles];

      const enriched = await enricher().enrich(
        seriesId,
        rows.map((row) => dto(row, downloadDto(state))),
      );

      // Antes do fix: thumb de torrent presente (hash na lista do player) e progresso da row órfã.
      expect(enriched.map((episode) => episode.thumbUrl)).toEqual([null, null]);
      expect(enriched.map((episode) => episode.progress)).toEqual([null, null]);
      expect(enriched[0]?.watched).toBe(false);
      // Gate de leitura, não purge: a row de progresso continua no banco.
      expect((await context.progress.listBySeries(seriesId)).has(first.id)).toBe(true);
    },
  );

  it.each(['queued', 'published', 'downloading', 'importing'] as const)(
    'spec52 G2: %s download without a file keeps the torrent thumb with v=<download id> and the progress',
    async (state) => {
      const { seriesId, rows } = await seed(null);
      const first = rows[0];
      if (first === undefined) throw new Error('missing row');
      await context.progress.upsert({
        episodeId: first.id,
        positionSeconds: 900,
        durationSeconds: 1000,
      });
      player.torrents = [playerTorrentWithShowFiles];

      const enriched = await enricher().enrich(
        seriesId,
        rows.map((row) => dto(row, downloadDto(state, 'q-live'))),
      );

      // Watch-while-downloading legítimo: o download vivo sustenta thumb (com v= do ciclo) e progresso.
      expect(enriched[0]?.thumbUrl).toBe(
        'http://player.test:8498/thumb/hash123/0?token=tok&t=100&v=q-live',
      );
      expect(enriched[0]?.progress).toEqual({
        positionSeconds: 900,
        durationSeconds: 1000,
        watched: true,
      });
      expect(enriched[1]?.thumbUrl).toBe(
        'http://player.test:8498/thumb/hash123/1?token=tok&t=30&v=q-live',
      );
      expect(enriched[1]?.progress).toBeNull();
    },
  );

  it('spec52: the torrent thumb version is stable within a download cycle and changes with a new one', async () => {
    const { seriesId, rows } = await seed(null);
    player.torrents = [playerTorrentWithShowFiles];
    const cycle = (queueItemId: string) =>
      enricher().enrich(
        seriesId,
        rows.map((row) => dto(row, downloadDto('downloading', queueItemId))),
      );

    const first = await cycle('q-cycle-1');
    const again = await cycle('q-cycle-1');
    const renewed = await cycle('q-cycle-2');

    expect(again[0]?.thumbUrl).toBe(first[0]?.thumbUrl);
    expect(first[0]?.thumbUrl).toContain('&v=q-cycle-1');
    expect(renewed[0]?.thumbUrl).toContain('&v=q-cycle-2');
    expect(renewed[0]?.thumbUrl).not.toBe(first[0]?.thumbUrl);
  });

  it('spec52 G3: an imported episode keeps the library thumb with v=<fileId> and its progress, even when the player still lists the old torrent', async () => {
    mkdirSync(join(library, 'Show'), { recursive: true });
    const file = join(library, 'Show', 'EP01.mkv');
    writeFileSync(file, 'x');
    const { seriesId, rows } = await seed(file);
    const first = rows[0];
    if (first === undefined) throw new Error('missing row');
    await context.progress.upsert({
      episodeId: first.id,
      positionSeconds: 10,
      durationSeconds: 1440,
    });
    player.torrents = [playerTorrentWithShowFiles];

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row) => dto(row, downloadDto('imported'))),
    );

    expect(enriched[0]?.thumbUrl).toBe(
      `http://player.test:8498/thumb/local/${libraryRef(file)}?token=tok&t=144&v=${first.file?.id}`,
    );
    expect(enriched[0]?.progress).toEqual({
      positionSeconds: 10,
      durationSeconds: 1440,
      watched: false,
    });
  });

  it('spec52: a cancelled download with a library file keeps the library thumb and progress (only the torrent source is gated)', async () => {
    mkdirSync(join(library, 'Show'), { recursive: true });
    const file = join(library, 'Show', 'EP01.mkv');
    writeFileSync(file, 'x');
    const { seriesId, rows } = await seed(file);
    const first = rows[0];
    if (first === undefined) throw new Error('missing row');
    await context.progress.upsert({
      episodeId: first.id,
      positionSeconds: 10,
      durationSeconds: 1440,
    });
    player.torrents = [playerTorrentWithShowFiles];

    const enriched = await enricher().enrich(
      seriesId,
      rows.map((row) => dto(row, downloadDto('cancelled'))),
    );

    expect(enriched[0]?.thumbUrl).toBe(
      `http://player.test:8498/thumb/local/${libraryRef(file)}?token=tok&t=144&v=${first.file?.id}`,
    );
    expect(enriched[0]?.thumbUrl).not.toContain('/thumb/hash123/');
    expect(enriched[0]?.progress).not.toBeNull();
  });
});
