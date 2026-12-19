import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../config/config.module.js';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { EPISODE_REPOSITORY, QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type {
  Episode,
  EpisodeFilePlayback,
  QueueItemTranslation,
  QueueItemWithContext,
} from '../db/types.js';
import { PlayerController } from './player.controller.js';
import { PLAYER_PORT, PLAYBACK_TRANSLATION_PORT } from './player.port.js';
import type {
  LiveTranslation,
  PlayerPort,
  PlayerSubtitleInfo,
  PlayerTorrent,
  TranslationDispatcherPort,
} from './player.port.js';
import { PlayerService } from './player.service.js';

/**
 * T36 frente B — the two routes as the web consumes them.
 *
 * Same fakes as the service spec, but through Nest + supertest, so this is the route-level proof of
 * the acceptance list: the three subtitle decisions and the three documented errors, with no
 * player and no translator running.
 */

const INFO_HASH = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const LOWER_HASH = INFO_HASH.toLowerCase();
const QUEUE_ID = '11111111-2222-3333-4444-555555555555';
const EPISODE_ID = 3;
const LIBRARY_PATH = '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E03.mkv';
const TORRENT_PATH = '[SubsPlease] Yagate Kimi ni Naru - 03 (1080p).mkv';

class FakePlayer implements PlayerPort {
  readonly translateCalls: { hash: string; index: number }[] = [];

  constructor(
    private readonly torrents: PlayerTorrent[] | Error,
    private readonly info: PlayerSubtitleInfo | Error = { tracks: [], ptbr: false, source: 'none' },
    private readonly live: LiveTranslation | null = {
      enabled: true,
      playlist: 'index_vtt_pt.m3u8',
    },
  ) {}

  async listTorrents(): Promise<PlayerTorrent[]> {
    if (this.torrents instanceof Error) throw this.torrents;
    return this.torrents;
  }

  async addTorrent(): Promise<boolean> {
    throw new Error('the controller never hands a magnet to the player');
  }

  async subtitleInfo(): Promise<PlayerSubtitleInfo> {
    if (this.info instanceof Error) throw this.info;
    return this.info;
  }

  async localSubtitleInfo(): Promise<PlayerSubtitleInfo> {
    return { tracks: [], ptbr: false, source: 'none' };
  }

  async enableLiveTranslation(hash: string, index: number): Promise<LiveTranslation | null> {
    this.translateCalls.push({ hash, index });
    return this.live;
  }

  /** T52: the playback routes never stop a session; the delete flow does. */
  async stopLibrarySession(): Promise<boolean> {
    throw new Error('the playback controller never stops a session');
  }

  /** Spec 49: the playback routes never purge; the delete flow does. */
  async purgeTorrentIndex(): Promise<never> {
    throw new Error('the playback controller never purges');
  }
}

class FakeTranslation implements TranslationDispatcherPort {
  readonly requested: string[] = [];

  async request(input: { path: string }): Promise<boolean> {
    this.requested.push(input.path);
    return true;
  }
}

class FakeQueue {
  constructor(
    private readonly rows: QueueItemWithContext[] = [],
    private readonly item: QueueItemWithContext | null = null,
    private readonly translation: string | null = null,
  ) {}

  async listBySeriesWithContext(): Promise<QueueItemWithContext[]> {
    return this.rows;
  }

  async findById(id: string): Promise<QueueItemWithContext | null> {
    return this.item !== null && this.item.id === id ? this.item : null;
  }

  async findTranslations(ids: string[]): Promise<Map<string, QueueItemTranslation>> {
    if (this.translation === null) return new Map();
    const found = new Map<string, QueueItemTranslation>();
    for (const id of ids) {
      if (this.item !== null && this.item.id === id) {
        found.set(id, {
          downloadId: id,
          status: this.translation,
          reason: null,
          file: LIBRARY_PATH,
          at: '2026-11-12T11:00:00.000Z',
        });
      }
    }
    return found;
  }

  async listImportedFiles(): Promise<
    Map<string, { episode: number; path: string; size: number }[]>
  > {
    return new Map();
  }
}

class FakeEpisodes {
  constructor(private readonly found: Episode | null) {}

  async findById(id: number): Promise<Episode | null> {
    return this.found !== null && this.found.id === id ? this.found : null;
  }

  async findFileByPath(path: string): Promise<Episode['file'] | null> {
    return this.found?.file?.path === path ? this.found.file : null;
  }

  async saveFilePlaybackByPath(
    path: string,
    playback: EpisodeFilePlayback | null,
  ): Promise<number> {
    if (this.found?.file?.path !== path) return 0;
    this.found.file = { ...this.found.file, playback: playback ?? undefined };
    return 1;
  }

  async clearFilePlaybackByPaths(paths: readonly string[]): Promise<number> {
    if (this.found?.file === null || this.found?.file === undefined) return 0;
    if (!paths.includes(this.found.file.path)) return 0;
    this.found.file = { ...this.found.file, playback: undefined };
    return 1;
  }
}

const torrent: PlayerTorrent = {
  hash: LOWER_HASH,
  name: '[SubsPlease] Yagate Kimi ni Naru (01-12) (1080p)',
  percentDone: 0.42,
  files: [
    {
      index: 0,
      name: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p).mkv',
      length: 900,
      bytesCompleted: 900,
    },
    { index: 1, name: TORRENT_PATH, length: 1_200, bytesCompleted: 400 },
  ],
};

const episode: Episode = {
  id: EPISODE_ID,
  seriesId: 12,
  season: 1,
  number: 3,
  title: 'Ao vivo',
  airDate: '2026-11-01T00:00:00.000Z',
  monitored: true,
  hasFile: false,
  file: {
    id: 7,
    episodeId: EPISODE_ID,
    path: LIBRARY_PATH,
    sourcePath: TORRENT_PATH,
    size: 1_200,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-11-12T11:00:00.000Z',
  },
};

const queueRow: QueueItemWithContext = {
  id: QUEUE_ID,
  seriesId: 12,
  releaseId: 90,
  season: 1,
  episodes: [3],
  magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
  torrentUrl: null,
  infoHash: INFO_HASH,
  state: 'downloading',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-11-12T10:00:00.000Z',
  updatedAt: '2026-11-12T10:05:00.000Z',
  seriesTitle: 'Yagate Kimi ni Naru',
  release: null,
};

interface Harness {
  app: NestExpressApplication;
  player: FakePlayer;
}

const openApps: NestExpressApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (
  options: {
    config?: AppConfig;
    torrents?: PlayerTorrent[] | Error;
    info?: PlayerSubtitleInfo | Error;
    live?: LiveTranslation | null;
    rows?: QueueItemWithContext[];
    item?: QueueItemWithContext | null;
    episodes?: Episode | null;
    /** Status of the stored translation delivery of the row (`'ok'`, `'failure'`, or none). */
    translation?: string | null;
  } = {},
): Promise<Harness> => {
  const player = new FakePlayer(options.torrents ?? [torrent], options.info, options.live);
  const queue = new FakeQueue(
    options.rows === undefined ? [queueRow] : options.rows,
    options.item === undefined ? queueRow : options.item,
    options.translation ?? null,
  );
  const episodes = new FakeEpisodes(options.episodes === undefined ? episode : options.episodes);

  const moduleRef = await Test.createTestingModule({
    controllers: [PlayerController],
    providers: [
      PlayerService,
      {
        provide: APP_CONFIG,
        useValue:
          options.config ??
          loadConfig({
            PLAYER_ENABLED: '1',
            PLAYER_URL: 'https://player.example',
            PLAYER_INTERNAL_URL: 'http://player:8080',
            PLAYER_TOKEN: 'secret',
          }),
      },
      { provide: PLAYER_PORT, useValue: player },
      { provide: PLAYBACK_TRANSLATION_PORT, useValue: new FakeTranslation() },
      { provide: QUEUE_REPOSITORY, useValue: queue },
      { provide: EPISODE_REPOSITORY, useValue: episodes },
    ],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await app.init();
  openApps.push(app);
  return { app, player };
};

const getEpisode = (app: NestExpressApplication, id: number | string = EPISODE_ID) =>
  request(app.getHttpServer()).get(`/api/v1/episodes/${id}/playback`);

const getQueue = (app: NestExpressApplication, id: string = QUEUE_ID) =>
  request(app.getHttpServer()).get(`/api/v1/queue/${id}/playback`);

describe('GET /api/v1/*/:id/playback — the three subtitle decisions', () => {
  it('ptbr embedded: mode live, the file pt-BR track, no live translation', async () => {
    const { app, player } = await boot({
      info: {
        tracks: [{ index: 2, lang: 'pt-BR', title: 'Português', text: true }],
        ptbr: true,
        source: 'embedded',
      },
    });

    const response = await getQueue(app).expect(200);

    expect(response.body).toMatchObject({
      enabled: true,
      mode: 'live',
      hash: LOWER_HASH,
      file_index: 1,
      title: '[SubsPlease] Yagate Kimi ni Naru (01-12) (1080p)',
      hls_url: `https://player.example/hls/${LOWER_HASH}/1/master.m3u8?token=secret`,
      subtitle: { state: 'ptbr', source: 'embedded' },
      playerUrl: 'https://player.example?token=secret',
      // The pair the player library takes (T38): nothing above changed for the old consumers.
      playerBaseUrl: 'https://player.example',
      playerToken: 'secret',
    });
    expect(player.translateCalls).toEqual([]);
  });

  it('ptbr translated: the stored delivery answers and the player is not asked for a translation', async () => {
    const { app, player } = await boot({ translation: 'ok' });

    const response = await getEpisode(app).expect(200);

    expect(response.body.subtitle).toEqual({
      state: 'ptbr',
      source: 'translated',
      translated: true,
      track: {
        ordinal: 0,
        index: null,
        lang: 'pt-BR',
        title: 'Português',
        source: 'translated',
      },
    });
    expect(response.body.reason).toBeUndefined();
    expect(player.translateCalls).toEqual([]);
  });

  it('live: the player is switched to live pt-BR for that pair and the answer says so', async () => {
    const { app, player } = await boot();

    const response = await getEpisode(app).expect(200);

    expect(response.body).toMatchObject({
      mode: 'live',
      file_index: 1,
      subtitle: { state: 'live', source: 'none' },
    });
    expect(player.translateCalls).toEqual([{ hash: LOWER_HASH, index: 1 }]);
  });
});

describe('GET /api/v1/*/:id/playback — the documented errors', () => {
  it('503 player_disabled when PLAYER_ENABLED=0, before any read', async () => {
    const { app, player } = await boot({ config: loadConfig({}) });

    const response = await getQueue(app).expect(503);
    expect(response.body).toMatchObject({ error: 'player_disabled' });
    expect(player.translateCalls).toEqual([]);

    const episodeResponse = await getEpisode(app).expect(503);
    expect(episodeResponse.body).toMatchObject({ error: 'player_disabled' });
  });

  it('404 not_found for an unknown episode and an unknown queue id', async () => {
    const { app } = await boot({ rows: [], item: null, episodes: null });

    expect((await getEpisode(app, 999).expect(404)).body).toMatchObject({ error: 'not_found' });
    expect((await getQueue(app, 'nope').expect(404)).body).toMatchObject({ error: 'not_found' });
  });

  it('404 not_found for a malformed episode id (never a raw 400/500)', async () => {
    const { app } = await boot();

    expect((await getEpisode(app, 'abc').expect(404)).body).toMatchObject({ error: 'not_found' });
  });

  it('502 player_unreachable when the player does not answer', async () => {
    const { app } = await boot({ torrents: new Error('ECONNREFUSED') });

    const response = await getQueue(app).expect(502);
    expect(response.body).toMatchObject({ error: 'player_unreachable' });
  });
});
