import {
  BadGatewayException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import type { EpisodeRepository, QueueRepository } from '../db/ports.js';
import type {
  Episode,
  EpisodeFile,
  QueueItem,
  QueueItemTranslation,
  QueueItemWithContext,
} from '../db/types.js';
import {
  PlayerNotReadyError,
  PlayerRefusedError,
  PlayerUnknownTorrentError,
  PlayerUnreachableError,
  playerFileVerdict,
} from './player.port.js';
import type {
  LiveTranslation,
  PlayerPort,
  PlayerSubtitleInfo,
  PlayerTorrent,
  TranslationDispatcherPort,
  TranslationRequest,
} from './player.port.js';
import { PlayerService } from './player.service.js';
import { PlayerClient } from './player.client.js';
import { PACK944_FILES } from '../progress/pack944.fixture.js';

/**
 * T36 frente B — the subtitle decision, tested where it lives.
 *
 * The player (liveplay) and the permanent-translation dispatcher are fakes: these specs are the
 * proof that the three outcomes are decided by what the player and `queue_item_translations` say,
 * with no network and no torrent client in the loop. The route-level behaviour (503/404/502 and the
 * three decisions as HTTP answers) is `player.controller.spec.ts`.
 */

const INFO_HASH = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const LOWER_HASH = INFO_HASH.toLowerCase();
const QUEUE_ID = '11111111-2222-3333-4444-555555555555';
const LIBRARY_PATH = '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E03.mkv';
const TORRENT_PATH = '[SubsPlease] Yagate Kimi ni Naru - 03 (1080p).mkv';

class FakePlayer implements PlayerPort {
  readonly subtitleCalls: { hash: string; index: number }[] = [];
  readonly localSubtitleCalls: string[] = [];
  readonly translateCalls: { hash: string; index: number }[] = [];
  /** Refs the delete flow asked the player to drop (T52). */
  readonly stoppedSessions: string[] = [];
  /** Answer of the session stop; `false` is a player that cannot be told (down, or no route). */
  stopAnswer = true;
  /** `true` makes the session stop throw, which the service must swallow. */
  stopThrows = false;
  /** Side effect of a confirmed session stop (the player's next probe sees the replaced file). */
  onStop: ((ref: string) => void) | null = null;
  /** Answer of `GET /api/local/subtitle-info`; separate from the torrent probe (T41). */
  localInfo: PlayerSubtitleInfo | Error = { tracks: [], ptbr: false, source: 'none' };
  /** Magnets handed over through `POST /api/torrents`, in call order (T37 F6 S3). */
  readonly addCalls: string[] = [];
  /** Answer of `addTorrent`; `false` is the player refusing or not answering at all. */
  addAnswer = true;
  /** Torrents the player lists; a spec swaps it to model "the add landed after the POST". */
  torrents: PlayerTorrent[] | Error;
  /** Side effect of an accepted `POST /api/torrents`. */
  onAdd: ((magnet: string) => void) | null = null;

  constructor(
    torrents: PlayerTorrent[] | Error,
    private readonly info: PlayerSubtitleInfo | Error = { tracks: [], ptbr: false, source: 'none' },
    private readonly live: LiveTranslation | null = {
      enabled: true,
      playlist: 'index_vtt_pt.m3u8',
    },
  ) {
    this.torrents = torrents;
  }

  async listTorrents(): Promise<PlayerTorrent[]> {
    if (this.torrents instanceof Error) throw this.torrents;
    return this.torrents;
  }

  async addTorrent(magnet: string): Promise<boolean> {
    this.addCalls.push(magnet);
    this.onAdd?.(magnet);
    return this.addAnswer;
  }

  async subtitleInfo(hash: string, index: number): Promise<PlayerSubtitleInfo> {
    this.subtitleCalls.push({ hash, index });
    if (this.info instanceof Error) throw this.info;
    return this.info;
  }

  async localSubtitleInfo(ref: string): Promise<PlayerSubtitleInfo> {
    this.localSubtitleCalls.push(ref);
    if (this.localInfo instanceof Error) throw this.localInfo;
    return this.localInfo;
  }

  async enableLiveTranslation(hash: string, index: number): Promise<LiveTranslation | null> {
    this.translateCalls.push({ hash, index });
    return this.live;
  }

  async stopLibrarySession(ref: string): Promise<boolean> {
    this.stoppedSessions.push(ref);
    if (this.stopThrows) throw new Error('player down');
    if (this.stopAnswer) this.onStop?.(ref);
    return this.stopAnswer;
  }

  /** Spec 49: playback never purges a torrent index; the delete flow does. */
  async purgeTorrentIndex(): Promise<never> {
    throw new Error('playback never purges a torrent index');
  }
}

/**
 * The permanent-translation port as the real `QueueTranslationDispatcher` exposes it: it answers
 * the same boolean as `TranslationService.requestForPlayback` (true when the job was accepted,
 * prioritized or already terminal; false when the file could not be read or the job was refused).
 */
class FakeTranslation implements TranslationDispatcherPort {
  readonly requests: TranslationRequest[] = [];

  constructor(private readonly answer = true) {}

  async request(request: TranslationRequest): Promise<boolean> {
    this.requests.push(request);
    return this.answer;
  }
}

class FakeQueue {
  constructor(
    private readonly rows: QueueItemWithContext[] = [],
    private readonly item: QueueItem | null = null,
    private readonly translations: Map<string, QueueItemTranslation> = new Map(),
    private readonly files: Map<
      string,
      { episode: number; path: string; size: number }[]
    > = new Map(),
  ) {}

  readonly translationLookups: string[][] = [];

  async listBySeriesWithContext(): Promise<QueueItemWithContext[]> {
    return this.rows;
  }

  async findById(id: string): Promise<QueueItem | null> {
    return this.item !== null && this.item.id === id ? this.item : null;
  }

  async findTranslations(ids: string[]): Promise<Map<string, QueueItemTranslation>> {
    this.translationLookups.push(ids);
    const found = new Map<string, QueueItemTranslation>();
    for (const id of ids) {
      const translation = this.translations.get(id);
      if (translation !== undefined) found.set(id, translation);
    }
    return found;
  }

  async listImportedFiles(): Promise<
    Map<string, { episode: number; path: string; size: number }[]>
  > {
    return this.files;
  }
}

class FakeEpisodes {
  constructor(private readonly episodes: Map<number, Episode>) {}

  async findById(id: number): Promise<Episode | null> {
    return this.episodes.get(id) ?? null;
  }

  async findFileByPath(path: string): Promise<EpisodeFile | null> {
    for (const episode of this.episodes.values()) {
      if (episode.file?.path === path) return episode.file;
    }
    return null;
  }

  async saveFilePlaybackByPath(path: string, playback: EpisodeFile['playback']): Promise<number> {
    let updated = 0;
    for (const episode of this.episodes.values()) {
      if (episode.file?.path !== path) continue;
      episode.file = {
        ...episode.file,
        playback: playback ?? {
          state: 'unverified',
          reason: null,
          path: null,
          size: null,
          mtimeMs: null,
        },
      };
      updated += 1;
    }
    return updated;
  }

  async clearFilePlaybackByPaths(paths: readonly string[]): Promise<number> {
    let updated = 0;
    for (const path of paths) updated += await this.saveFilePlaybackByPath(path, undefined);
    return updated;
  }
}

const enabledConfig = (overrides: Record<string, string> = {}): AppConfig =>
  loadConfig({
    PLAYER_ENABLED: '1',
    PLAYER_URL: 'https://player.example',
    PLAYER_INTERNAL_URL: 'http://player:8080',
    PLAYER_TOKEN: 'secret',
    ...overrides,
  });

const torrent = (overrides: Partial<PlayerTorrent> = {}): PlayerTorrent => ({
  hash: LOWER_HASH,
  name: '[SubsPlease] Yagate Kimi ni Naru (01-12) (1080p)',
  percentDone: 0.42,
  files: [
    { index: 0, name: 'readme.txt', length: 10, bytesCompleted: 10 },
    {
      index: 1,
      name: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p).mkv',
      length: 900,
      bytesCompleted: 900,
    },
    { index: 2, name: TORRENT_PATH, length: 1_200, bytesCompleted: 400 },
    {
      index: 3,
      name: '[SubsPlease] Yagate Kimi ni Naru - 03 (1080p).ass',
      length: 40,
      bytesCompleted: 0,
    },
  ],
  ...overrides,
});

const episode = (overrides: Partial<Episode> = {}): Episode => ({
  id: 3,
  seriesId: 12,
  season: 1,
  number: 3,
  title: 'Ao vivo',
  airDate: '2026-11-01T00:00:00.000Z',
  monitored: true,
  hasFile: false,
  file: null,
  ...overrides,
});

const queueRow = (overrides: Partial<QueueItemWithContext> = {}): QueueItemWithContext => ({
  id: QUEUE_ID,
  seriesId: 12,
  releaseId: 90,
  season: 1,
  episodes: [1, 2, 3],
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
  ...overrides,
});

const delivery = (
  status: string,
  reason: string | null = null,
  at = '2026-11-12T11:00:00.000Z',
): QueueItemTranslation => ({
  downloadId: QUEUE_ID,
  status,
  reason,
  file: LIBRARY_PATH,
  at,
});

const refOf = (path: string): string => Buffer.from(path, 'utf8').toString('base64url');

interface Harness {
  service: PlayerService;
  player: FakePlayer;
  translation: FakeTranslation;
  queue: FakeQueue;
}

const build = (
  options: {
    config?: AppConfig;
    torrents?: PlayerTorrent[] | Error;
    info?: PlayerSubtitleInfo | Error;
    localInfo?: PlayerSubtitleInfo | Error;
    live?: LiveTranslation | null;
    rows?: QueueItemWithContext[];
    item?: QueueItem | null;
    translations?: QueueItemTranslation[];
    files?: Map<string, { episode: number; path: string; size: number }[]>;
    episodes?: Episode[];
    dispatch?: boolean;
  } = {},
): Harness => {
  const player = new FakePlayer(options.torrents ?? [torrent()], options.info, options.live);
  if (options.localInfo !== undefined) player.localInfo = options.localInfo;
  const dispatcher = new FakeTranslation(options.dispatch);
  const queue = new FakeQueue(
    options.rows ?? [queueRow()],
    options.item === undefined ? queueRow() : options.item,
    new Map((options.translations ?? []).map((entry) => [entry.downloadId, entry])),
    options.files ?? new Map(),
  );
  const episodes = new FakeEpisodes(
    new Map((options.episodes ?? [episode()]).map((entry) => [entry.id, entry])),
  );

  const service = new PlayerService(
    options.config ?? enabledConfig(),
    player,
    dispatcher,
    episodes as unknown as EpisodeRepository,
    queue as unknown as QueueRepository,
  );
  return { service, player, translation: dispatcher, queue };
};

describe('PlayerService — config defaults (docs/contracts.md §Runtime configuration)', () => {
  it('ships the player off, an in-stack internal URL and no public URL/token', () => {
    const config = loadConfig({});

    expect(config.playerEnabled).toBe(false);
    expect(config.playerUrl).toBe('');
    expect(config.playerInternalUrl).toBe('http://player:8080');
    expect(config.playerToken).toBe('');
  });

  it('reads PLAYER_ENABLED/URL/INTERNAL_URL/TOKEN and rejects a non-boolean flag', () => {
    const config = enabledConfig({ PLAYER_TOKEN: 'tok' });
    expect(config.playerEnabled).toBe(true);
    expect(config.playerUrl).toBe('https://player.example');
    expect(config.playerToken).toBe('tok');

    expect(() => loadConfig({ PLAYER_ENABLED: 'yes' })).toThrow(/PLAYER_ENABLED must be 0 or 1/);
    expect(() => loadConfig({ PLAYER_INTERNAL_URL: 'player:8080' })).toThrow(
      /PLAYER_INTERNAL_URL must be an absolute http\(s\) URL/,
    );
    expect(() => loadConfig({ PLAYER_URL: 'https://player.example' })).not.toThrow();
  });
});

describe('PlayerService — the three subtitle decisions', () => {
  it('1. serves the embedded pt-BR track and never asks for a translation', async () => {
    const { service, player, translation } = build({
      info: {
        tracks: [{ index: 2, lang: 'pt-BR', title: 'Português', text: true }],
        ptbr: true,
        source: 'embedded',
      },
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer).toMatchObject({
      enabled: true,
      mode: 'live',
      hash: LOWER_HASH,
      file_index: 2,
      title: '[SubsPlease] Yagate Kimi ni Naru (01-12) (1080p)',
      hls_url: `https://player.example/hls/${LOWER_HASH}/2/master.m3u8?token=secret`,
      subtitle: {
        state: 'ptbr',
        source: 'embedded',
        translated: false,
        track: {
          ordinal: 0,
          index: 2,
          lang: 'pt-BR',
          title: 'Português',
          source: 'embedded',
        },
      },
      playerUrl: 'https://player.example?token=secret',
    });
    // An embedded track needs nothing translated: no live switch, no permanent request, no note.
    expect(answer.reason).toBeUndefined();
    expect(player.translateCalls).toEqual([]);
    expect(translation.requests).toEqual([]);
  });

  it('2. serves a stored translation without asking the player again', async () => {
    const { service, player, translation } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: TORRENT_PATH,
            size: 1_200,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      translations: [delivery('ok')],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.mode).toBe('file');
    expect(answer.subtitle).toEqual({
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
    expect(player.translateCalls).toEqual([]);
    expect(translation.requests).toEqual([]);
  });

  it('3. turns live translation on for the pair and requests the permanent one', async () => {
    const { service, player, translation } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: TORRENT_PATH,
            size: 1_200,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.mode).toBe('file');
    expect(answer.file_index).toBe(2);
    expect(answer.subtitle).toEqual({
      state: 'live',
      source: 'none',
      translated: true,
      track: null,
    });
    expect(answer.reason).toBeUndefined();
    expect(player.translateCalls).toEqual([{ hash: LOWER_HASH, index: 2 }]);
    expect(translation.requests).toEqual([
      {
        downloadId: QUEUE_ID,
        seriesId: 12,
        season: 1,
        episode: 3,
        path: LIBRARY_PATH,
        title: 'Ao vivo',
        revision: 'none',
      },
    ]);
  });

  it('stops live and permanent translation for a no_translatable_subtitle skip', async () => {
    const { service, player, translation } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: TORRENT_PATH,
            size: 1_200,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      translations: [delivery('skipped', 'no_translatable_subtitle')],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.subtitle).toEqual({
      state: 'none',
      source: 'none',
      translated: false,
      track: null,
    });
    expect(answer.reason).toBe('no_translatable_subtitle');
    expect(player.translateCalls).toEqual([]);
    expect(translation.requests).toEqual([]);
  });

  it('stops live and permanent translation for a legacy has_pt skip', async () => {
    const { service, player, translation } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: TORRENT_PATH,
            size: 1_200,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      translations: [delivery('skipped', 'ja tem PT: por')],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.subtitle).toEqual({
      state: 'none',
      source: 'none',
      translated: false,
      track: null,
    });
    expect(answer.reason).toBe('portuguese_track_present');
    expect(player.translateCalls).toEqual([]);
    expect(translation.requests).toEqual([]);
  });

  it('still asks for live and permanent translation after an original_replaced skip', async () => {
    const { service, player, translation } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: TORRENT_PATH,
            size: 1_200,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      translations: [delivery('skipped', 'original_replaced')],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.subtitle.state).toBe('live');
    expect(player.translateCalls).toHaveLength(1);
    expect(translation.requests).toHaveLength(1);
  });

  it('asks again with the deferred status revision when there is no space', async () => {
    const { service, player, translation } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: TORRENT_PATH,
            size: 1_200,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      translations: [delivery('deferred', 'no_space', '2026-11-12T11:30:00.000Z')],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.subtitle.state).toBe('live');
    expect(player.translateCalls).toHaveLength(1);
    expect(translation.requests).toHaveLength(1);
    expect(translation.requests[0]).toMatchObject({
      revision: 'deferred@2026-11-12T11:30:00.000Z',
    });
  });
});

describe('PlayerService — the chosen pt-BR track and the negative translation rule (T41)', () => {
  it('names the PT track by ordinal and lang when the tag alone would miss it', async () => {
    const { service, player, translation } = build({
      info: {
        tracks: [
          { index: 1, lang: 'eng', title: 'English', text: true, default: true },
          { index: 2, lang: 'und', title: 'Português', text: true, default: false },
        ],
        ptbr: true,
        source: 'embedded',
        defaultOrdinal: 0,
        defaultIndex: 1,
        defaultLang: 'eng',
      },
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.subtitle).toEqual({
      state: 'ptbr',
      source: 'embedded',
      translated: false,
      track: {
        ordinal: 1,
        index: 2,
        lang: 'und',
        title: 'Português',
        source: 'embedded',
      },
    });
    // The tracker's own negative rule: PT present means no live and no permanent translation.
    expect(player.translateCalls).toEqual([]);
    expect(translation.requests).toEqual([]);
  });

  it('still names the engine default when no track matches the lang/title predicate', async () => {
    const { service } = build({
      info: {
        tracks: [{ index: 4, lang: 'pob', title: '', text: true, default: true }],
        ptbr: true,
        source: 'embedded',
        defaultOrdinal: 0,
      },
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.subtitle.track).toMatchObject({ ordinal: 0, index: 4, lang: 'pob' });
  });
});

describe('PlayerService — the live path never takes the playback down', () => {
  it('answers subtitle:none with a reason when the player refuses the live pair', async () => {
    const { service, player } = build({ live: null });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.subtitle).toEqual({
      state: 'none',
      source: 'none',
      translated: false,
      track: null,
    });
    expect(answer.reason).toBe('live_translation_unavailable,translation_pending_import');
    expect(player.translateCalls).toHaveLength(1);
  });

  it('keeps playing when the permanent request is refused (translation_request_failed)', async () => {
    const { service, translation } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: TORRENT_PATH,
            size: 1_200,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      torrents: [torrent({ percentDone: 1 })],
      dispatch: false,
    });

    const answer = await service.forEpisode('3');

    expect(answer.subtitle).toEqual({
      state: 'live',
      source: 'none',
      translated: true,
      track: null,
    });
    expect(answer.reason).toBe('translation_request_failed');
    expect(translation.requests).toHaveLength(1);
    expect(translation.requests[0]).toMatchObject({ path: LIBRARY_PATH, episode: 3, seriesId: 12 });
  });

  it('notes that a still-downloading episode has no library file to translate yet', async () => {
    const { service, translation } = build();

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.mode).toBe('live');
    expect(answer.reason).toBe('translation_pending_import');
    expect(translation.requests).toEqual([]);
  });

  it('does not consider a failed translation delivery as a stored track', async () => {
    const { service, player } = build({ translations: [delivery('failure')] });

    await service.forQueue(QUEUE_ID);

    expect(player.translateCalls).toHaveLength(1);
  });
});

describe('PlayerService — index, mode and the unplayable cases', () => {
  it('plays the episode file named by episode_files.source_path, not the largest video', async () => {
    const { service } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [
        episode({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 3,
            path: LIBRARY_PATH,
            sourcePath: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p).mkv',
            size: 900,
            quality: '1080p',
            releaseGroup: 'SubsPlease',
            importedAt: '2026-11-12T11:00:00.000Z',
          },
        }),
      ],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.file_index).toBe(1);
  });

  it('sem arquivo importado, plays the file named for the asked episode, not the largest in the pack', async () => {
    const pack = torrent({
      percentDone: 0.42,
      files: [
        { index: 0, name: '[SubsPlease] Show - 01 (1080p).mkv', length: 900, bytesCompleted: 900 },
        {
          index: 1,
          name: '[SubsPlease] Show - 02 (1080p).mkv',
          length: 1200,
          bytesCompleted: 1200,
        },
        {
          index: 2,
          name: '[SubsPlease] Show - 60 (1080p).mkv',
          length: 5000,
          bytesCompleted: 5000,
        },
      ],
    });
    const named = build({
      rows: [queueRow({ episodes: [1], state: 'downloading' })],
      episodes: [episode({ id: 19, number: 1, hasFile: false, file: null })],
      torrents: [pack],
    });

    const answer = await named.service.forEpisode('19');

    expect(answer.mode).toBe('live');
    expect(answer.file_index).toBe(0);
  });

  it('sem arquivo nomeado para o episodio pedido, refuses the pack instead of playing the largest', async () => {
    const pack = torrent({
      percentDone: 0.42,
      files: [
        { index: 0, name: '[SubsPlease] Show - 01 (1080p).mkv', length: 900, bytesCompleted: 900 },
        {
          index: 1,
          name: '[SubsPlease] Show - 60 (1080p).mkv',
          length: 5000,
          bytesCompleted: 5000,
        },
      ],
    });
    const unmatched = build({
      rows: [queueRow({ episodes: [7], state: 'downloading' })],
      episodes: [episode({ id: 19, number: 7, hasFile: false, file: null })],
      torrents: [pack],
    });

    const answer = await unmatched.service.forEpisode('19');

    expect(answer.mode).toBe('none');
    expect(answer.file_index).toBeNull();
    expect(answer.reason).toBe('file_unknown');
  });

  it('rota de fila de episodio unico (checklist C12): row episodes:[1] no pack944 escolhe o indice 0, nao o maior (59)', async () => {
    const { service } = build({
      item: queueRow({ episodes: [1], state: 'downloading' }),
      torrents: [
        torrent({
          percentDone: 0.42,
          files: PACK944_FILES.map((file) => ({ ...file, bytesCompleted: 0 })),
        }),
      ],
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.mode).toBe('live');
    expect(answer.file_index).toBe(0);
  });

  it('forQueue dedicado pack944 (C3/C12): row de 1 episodio em download escolhe pelo numero da row, nunca o maior — nem com tamanhos invertidos', async () => {
    // Tamanhos invertidos de proposito: no fixture invertido o maior arquivo e o indice 4
    // (ep. 5), entao qualquer chute por tamanho — maior (4) ou primeiro do pack original (59) —
    // erra; so o numero do episodio da row acerta o indice 0.
    const inverted = PACK944_FILES.map((file, i) => ({
      ...file,
      length: PACK944_FILES[PACK944_FILES.length - 1 - i]!.length,
      bytesCompleted: 0,
    }));
    const { service } = build({
      item: queueRow({ episodes: [1], state: 'downloading' }),
      torrents: [torrent({ percentDone: 0.42, files: inverted })],
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.mode).toBe('live');
    expect(answer.file_index).toBe(0);
  });

  it('answers mode:none without an infohash and never calls the player', async () => {
    const { service, player } = build({ item: queueRow({ infoHash: null }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer).toMatchObject({ mode: 'none', hash: null, file_index: null, hls_url: null });
    expect(answer.reason).toBe('no_info_hash');
    expect(player.subtitleCalls).toEqual([]);
  });

  it('answers mode:none when the player does not carry the torrent (removed or never added)', async () => {
    const { service } = build({ torrents: [] });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer).toMatchObject({
      mode: 'none',
      hash: LOWER_HASH,
      file_index: null,
      hls_url: null,
    });
    expect(answer.reason).toBe('torrent_not_in_player');
  });

  it('answers mode:none when the torrent carries no video file', async () => {
    const { service } = build({
      torrents: [
        torrent({ files: [{ index: 0, name: 'info.txt', length: 10, bytesCompleted: 10 }] }),
      ],
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.reason).toBe('file_unknown');
    expect(answer.hls_url).toBeNull();
  });

  it('omits hls_url when PLAYER_URL is empty, keeping the rest of the answer', async () => {
    const { service } = build({ config: enabledConfig({ PLAYER_URL: '' }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.hls_url).toBeNull();
    expect(answer.playerUrl).toBe('');
    expect(answer.reason).toBe('player_url_unset,translation_pending_import');
  });

  it('answers mode:none for an episode no queue row ever produced', async () => {
    const { service } = build({ rows: [] });

    const answer = await service.forEpisode('3');

    expect(answer.reason).toBe('no_download');
    expect(answer.title).toBe('Ao vivo');
  });

  it('picks an imported row over a newer re-grab for the same episode', async () => {
    const imported = queueRow({
      id: 'aaaaaaaa-1111-2222-3333-444444444444',
      state: 'imported',
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    const regrab = queueRow({
      id: 'bbbbbbbb-1111-2222-3333-444444444444',
      state: 'downloading',
      createdAt: '2026-11-12T00:00:00.000Z',
    });
    const { service } = build({
      rows: [regrab, imported],
      episodes: [episode({ hasFile: true })],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.mode).toBe('file');
  });

  /**
   * T71, the re-download: the imported row that outlived its file must not answer for the episode
   * while a new download of it is in flight — it can only say `no_file`, and the TV would spin on
   * that answer even though the player already carries the torrent being prepared.
   */
  it('answers with the live re-grab when the imported row lost its file (T71)', async () => {
    const imported = queueRow({
      id: 'aaaaaaaa-1111-2222-3333-444444444444',
      state: 'imported',
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    const regrab = queueRow({
      id: 'bbbbbbbb-1111-2222-3333-444444444444',
      state: 'published',
      createdAt: '2026-11-20T00:00:00.000Z',
      prepareState: 'ready',
    });
    const { service } = build({
      rows: [regrab, imported],
      episodes: [episode({ hasFile: false, file: null })],
      torrents: [torrent({ percentDone: 0.2 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer.mode).toBe('live');
    expect(answer.reason).not.toBe('no_file');
  });
});

describe('PlayerService — the playerUrl handed to the web carries the token (B2)', () => {
  it('appends ?token=<url-encoded> when PLAYER_TOKEN is set', async () => {
    const { service } = build({ config: enabledConfig({ PLAYER_TOKEN: 'sekret tok&1' }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.playerUrl).toBe('https://player.example?token=sekret%20tok%261');
  });

  it('appends nothing when the player runs without a token', async () => {
    const { service } = build({ config: enabledConfig({ PLAYER_TOKEN: '' }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.playerUrl).toBe('https://player.example');
    expect(answer.playerUrl).not.toContain('token=');
  });

  it('joins with & when PLAYER_URL already carries a query', async () => {
    const { service } = build({
      config: enabledConfig({
        PLAYER_URL: 'https://player.example/play?lang=pt',
        PLAYER_TOKEN: 'secret',
      }),
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.playerUrl).toBe('https://player.example/play?lang=pt&token=secret');
  });

  it('keeps the token on an unplayable answer, where the web still needs the base', async () => {
    const { service } = build({ item: queueRow({ infoHash: null }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.mode).toBe('none');
    expect(answer.playerUrl).toBe('https://player.example?token=secret');
  });
});

describe('PlayerService — playerBaseUrl and playerToken, the pair the player library takes (T38)', () => {
  it('hands the origin and the credential apart on a playable torrent', async () => {
    const { service } = build({ config: enabledConfig({ PLAYER_TOKEN: 'sekret' }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.playerBaseUrl).toBe('https://player.example');
    expect(answer.playerToken).toBe('sekret');
    // The compatibility fields do not move: `playerUrl` still carries the token for an iframe.
    expect(answer.playerUrl).toBe('https://player.example?token=sekret');
    expect(answer.playerBaseUrl).not.toContain('token=');
  });

  it('answers an empty token when the player runs without one, and keeps the base', async () => {
    const { service } = build({ config: enabledConfig({ PLAYER_TOKEN: '' }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.playerToken).toBe('');
    expect(answer.playerBaseUrl).toBe('https://player.example');
    expect(answer.playerUrl).toBe('https://player.example');
  });

  it('answers both as empty strings when PLAYER_URL is not configured at all', async () => {
    const { service } = build({ config: enabledConfig({ PLAYER_URL: '' }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.playerBaseUrl).toBe('');
    expect(answer.playerUrl).toBe('');
  });

  it('rewrites a loopback PLAYER_URL with the request host and keeps the token out of it', async () => {
    const { service } = build({
      config: enabledConfig({
        PLAYER_URL: 'http://127.0.0.1:8498',
        PLAYER_TOKEN: 'tok',
      }),
    });

    const answer = await service.forQueue(QUEUE_ID, '192.168.1.12:8481');

    expect(answer.playerBaseUrl).toBe('http://192.168.1.12:8498');
    expect(answer.playerToken).toBe('tok');
    expect(answer.playerUrl).toBe('http://192.168.1.12:8498?token=tok');
  });

  it('carries the pair on an unplayable answer, where the web has nothing else to go on', async () => {
    const { service } = build({ item: queueRow({ infoHash: null }) });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.mode).toBe('none');
    expect(answer.playerBaseUrl).toBe('https://player.example');
    expect(answer.playerToken).toBe('secret');
  });
});

describe('PlayerService — the three documented errors', () => {
  it('503 player_disabled before any read', async () => {
    const { service, player } = build({ config: loadConfig({}) });

    await expect(service.forQueue(QUEUE_ID)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.forEpisode('3')).rejects.toMatchObject({
      response: { error: 'player_disabled' },
    });
    expect(player.subtitleCalls).toEqual([]);
  });

  it('404 not_found for an unknown episode, an unknown queue id and a malformed id', async () => {
    const { service } = build({ rows: [] });

    await expect(service.forEpisode('999')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.forQueue('does-not-exist')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.forEpisode('3abc')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('502 player_unreachable when the player does not answer the torrent list', async () => {
    const { service } = build({ torrents: new PlayerUnreachableError('timeout') });

    await expect(service.forQueue(QUEUE_ID)).rejects.toBeInstanceOf(BadGatewayException);
    await expect(service.forQueue(QUEUE_ID)).rejects.toMatchObject({
      response: { error: 'player_unreachable' },
    });
  });

  it('502 player_unreachable when the subtitle probe fails, but not when the pair is gone', async () => {
    const down = build({ info: new PlayerUnreachableError('boom') });
    await expect(down.service.forQueue(QUEUE_ID)).rejects.toMatchObject({
      response: { error: 'player_unreachable' },
    });

    const gone = build({ info: new PlayerUnknownTorrentError(LOWER_HASH) });
    const answer = await gone.service.forQueue(QUEUE_ID);
    expect(answer.subtitle).toEqual({
      state: 'none',
      source: 'none',
      translated: false,
      track: null,
    });
    expect(answer.reason).toBe('file_unknown');
  });
});

describe('PlayerService — a loopback PLAYER_URL follows the host the api was reached on', () => {
  it('rewrites 127.0.0.1 to the request host, keeping scheme and port', async () => {
    const { service } = build({
      config: enabledConfig({ PLAYER_URL: 'http://127.0.0.1:8498', PLAYER_TOKEN: 'tok' }),
    });

    const answer = await service.forQueue(QUEUE_ID, '192.168.1.12:8481');

    expect(answer.playerUrl).toBe('http://192.168.1.12:8498?token=tok');
    expect(answer.hls_url ?? '').toContain('http://192.168.1.12:8498/hls/');
  });

  it('leaves a non-loopback base untouched (domain/ingress deploy)', async () => {
    const { service } = build({
      config: enabledConfig({ PLAYER_URL: 'https://player.example', PLAYER_TOKEN: 'tok' }),
    });

    const answer = await service.forQueue(QUEUE_ID, '192.168.1.12:8481');

    expect(answer.playerUrl).toBe('https://player.example?token=tok');
  });

  it('keeps 127.0.0.1 when the request itself is loopback', async () => {
    const { service } = build({
      config: enabledConfig({ PLAYER_URL: 'http://127.0.0.1:8498', PLAYER_TOKEN: '' }),
    });

    const answer = await service.forQueue(QUEUE_ID, '127.0.0.1:8481');

    expect(answer.playerUrl).toBe('http://127.0.0.1:8498');
  });
});

describe('PlayerService — an episode already on disk plays as a file (library_file)', () => {
  // A real library on disk: `episode_files` names absolute paths, and the service stats them.
  const root = mkdtempSync(join(tmpdir(), 'anime-playback-'));
  const movie = join(
    root,
    'Tokyo Revengers',
    'Season 4',
    'Tokyo Revengers - S04E06 - Shows Her Color HDTV-1080p.mkv',
  );

  beforeAll(() => {
    mkdirSync(join(root, 'Tokyo Revengers', 'Season 4'), { recursive: true });
    writeFileSync(movie, 'not really a video, but it is a regular file');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const libraryFile = (path: string): EpisodeFile => ({
    id: 77,
    episodeId: 19,
    path,
    sourcePath: path,
    method: 'none',
    size: 471_345_200,
    quality: null,
    releaseGroup: null,
    importedAt: '2026-11-13T19:27:31.550Z',
  });

  const libraryEpisode = (path = movie): Episode =>
    episode({
      id: 19,
      season: 4,
      number: 6,
      title: 'Shows Her Color',
      hasFile: true,
      file: libraryFile(path),
    });

  /** Config whose library is the temp root, so "inside LIBRARY_PATH" is measurable. */
  const config = (overrides: Record<string, string> = {}): AppConfig =>
    enabledConfig({ LIBRARY_PATH: root, ...overrides });

  it('answers mode:file with the local HLS url and the local deep link', async () => {
    const { service } = build({ rows: [], config: config(), episodes: [libraryEpisode()] });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('file');
    expect(answer.hash).toBeNull();
    expect(answer.file_index).toBeNull();
    expect(answer.hls_url).toContain('/hls/local/');
    expect(answer.hls_url).toBe(
      `https://player.example/hls/local/${refOf(movie)}/master.m3u8?token=secret`,
    );
    expect(answer.playerUrl).toBe(
      `https://player.example?token=secret&local=${refOf(movie)}&autoplay=1`,
    );
    expect(answer.reason).toBe('library_file');
    // T38: the library mounts from a base + token pair, so a library file answers both too — the
    // local ref itself stays inside `hls_url`/`playerUrl`, which the library-derived target reads.
    expect(answer.playerBaseUrl).toBe('https://player.example');
    expect(answer.playerToken).toBe('secret');
  });

  it('probes a library file and answers its PT-BR track instead of blindly "none" (T41)', async () => {
    const { service, player, translation } = build({
      rows: [],
      config: config(),
      episodes: [libraryEpisode()],
      localInfo: {
        tracks: [
          { index: 1, lang: 'eng', title: 'English', text: true, default: true },
          { index: 2, lang: 'por', title: 'Brazilian', text: true, default: false },
        ],
        ptbr: true,
        source: 'embedded',
        defaultOrdinal: 0,
      },
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('file');
    expect(answer.subtitle).toEqual({
      state: 'ptbr',
      source: 'embedded',
      translated: false,
      track: {
        ordinal: 1,
        index: 2,
        lang: 'por',
        title: 'Brazilian',
        source: 'embedded',
      },
    });
    expect(player.localSubtitleCalls).toEqual([refOf(movie)]);
    // A library file is on disk: nothing is sent to the translator either.
    expect(translation.requests).toEqual([]);
  });

  it('caches a library probe by path + mtime, so a poll does not re-probe the same file', async () => {
    const { service, player } = build({
      rows: [],
      config: config(),
      episodes: [libraryEpisode()],
      localInfo: {
        tracks: [{ index: 2, lang: 'por', title: 'Português', text: true, default: true }],
        ptbr: true,
        source: 'embedded',
        defaultOrdinal: 0,
      },
    });

    const first = await service.forEpisode('19');
    const second = await service.forEpisode('19');

    expect(first.subtitle).toEqual(second.subtitle);
    expect(player.localSubtitleCalls).toHaveLength(1);
  });

  describe('spec 71 — library playback after a background translation', () => {
    const staleInfo: PlayerSubtitleInfo = { tracks: [], ptbr: false, source: 'none' };
    const ptbrTrack: PlayerSubtitleInfo = {
      tracks: [
        { index: 9, lang: 'eng', title: 'English', text: true, default: false },
        { index: 10, lang: 'por', title: 'PT-BR', text: true, default: true },
      ],
      ptbr: true,
      source: 'embedded',
      defaultOrdinal: 1,
    };
    const importedRow = (): QueueItemWithContext =>
      queueRow({ season: 4, episodes: [6], state: 'imported' });
    const refreshedSubtitle = {
      state: 'ptbr',
      source: 'embedded',
      translated: false,
      track: {
        ordinal: 1,
        index: 10,
        lang: 'por',
        title: 'PT-BR',
        source: 'embedded',
      },
    };

    it('drops the stale player session and re-probes past the cache after translation ok (T1)', async () => {
      const { service, player, translation } = build({
        rows: [importedRow()],
        config: config(),
        episodes: [libraryEpisode()],
        translations: [delivery('ok')],
        localInfo: staleInfo,
      });
      // BEFORE: the player's cached probe answers "no PT-BR" for the file the translator replaced.
      player.onStop = () => {
        player.localInfo = ptbrTrack;
      };

      const answer = await service.forEpisode('19');

      // DURING: exactly one stop of the stale session and a fresh probe past the 30 s cache.
      expect(player.stoppedSessions).toEqual([refOf(movie)]);
      expect(player.localSubtitleCalls).toEqual([refOf(movie), refOf(movie)]);
      // AFTER: playback serves the embedded PT-BR track of the new MKV.
      expect(answer.mode).toBe('file');
      expect(answer.subtitle).toEqual(refreshedSubtitle);
      // NEGATIVE: no live or permanent translation request, no torrent probe.
      expect(player.translateCalls).toEqual([]);
      expect(player.subtitleCalls).toEqual([]);
      expect(translation.requests).toEqual([]);
    });

    it('refreshes the queue route from the library file after translation ok (spec 71)', async () => {
      const { service, player } = build({
        config: config(),
        item: importedRow(),
        files: new Map([[QUEUE_ID, [{ episode: 6, path: movie, size: 471_345_200 }]]]),
        translations: [delivery('ok')],
        localInfo: staleInfo,
      });
      player.onStop = () => {
        player.localInfo = ptbrTrack;
      };

      const answer = await service.forQueue(QUEUE_ID);

      expect(player.stoppedSessions).toEqual([refOf(movie)]);
      expect(player.localSubtitleCalls).toHaveLength(2);
      expect(answer.subtitle).toEqual(refreshedSubtitle);
    });

    it.each([
      ['skipped', [delivery('skipped', 'no_translatable_subtitle')]],
      ['deferred', [delivery('deferred', 'no_space')]],
      ['failure', [delivery('failure')]],
      ['translating', [delivery('translating')]],
      ['null', []],
    ])(
      'does not stop the session or force a second probe for %s (T2)',
      async (_name, translations) => {
        const { service, player } = build({
          rows: [importedRow()],
          config: config(),
          episodes: [libraryEpisode()],
          translations,
          localInfo: staleInfo,
        });
        player.onStop = () => {
          player.localInfo = ptbrTrack;
        };

        const answer = await service.forEpisode('19');

        expect(player.stoppedSessions).toEqual([]);
        expect(player.localSubtitleCalls).toHaveLength(1);
        expect(answer.subtitle.state).toBe('none');
      },
    );

    it('keeps the stale none answer when the stop is refused or throws (T3)', async () => {
      const refused = build({
        rows: [importedRow()],
        config: config(),
        episodes: [libraryEpisode()],
        translations: [delivery('ok')],
        localInfo: staleInfo,
      });
      refused.player.stopAnswer = false;
      refused.player.onStop = () => {
        refused.player.localInfo = ptbrTrack;
      };

      const refusedAnswer = await refused.service.forEpisode('19');
      expect(refused.player.stoppedSessions).toEqual([refOf(movie)]);
      expect(refused.player.localSubtitleCalls).toHaveLength(1);
      expect(refusedAnswer.subtitle.state).toBe('none');

      const throwing = build({
        rows: [importedRow()],
        config: config(),
        episodes: [libraryEpisode()],
        translations: [delivery('ok')],
        localInfo: staleInfo,
      });
      throwing.player.stopThrows = true;

      const throwingAnswer = await throwing.service.forEpisode('19');
      expect(throwing.player.stoppedSessions).toEqual([refOf(movie)]);
      expect(throwing.player.localSubtitleCalls).toHaveLength(1);
      expect(throwingAnswer.subtitle.state).toBe('none');
    });

    it('stops nothing when the probe already answers pt-BR (T4)', async () => {
      const { service, player } = build({
        rows: [importedRow()],
        config: config(),
        episodes: [libraryEpisode()],
        translations: [delivery('ok')],
        localInfo: ptbrTrack,
      });

      const answer = await service.forEpisode('19');

      expect(player.stoppedSessions).toEqual([]);
      expect(player.localSubtitleCalls).toHaveLength(1);
      expect(answer.subtitle).toEqual(refreshedSubtitle);
    });

    it('serves the refreshed probe from the 30 s cache on the next poll (T5)', async () => {
      const { service, player } = build({
        rows: [importedRow()],
        config: config(),
        episodes: [libraryEpisode()],
        translations: [delivery('ok')],
        localInfo: staleInfo,
      });
      player.onStop = () => {
        player.localInfo = ptbrTrack;
      };

      const first = await service.forEpisode('19');
      const second = await service.forEpisode('19');

      expect(first.subtitle).toEqual(refreshedSubtitle);
      expect(second.subtitle).toEqual(refreshedSubtitle);
      expect(player.stoppedSessions).toEqual([refOf(movie)]);
      expect(player.localSubtitleCalls).toEqual([refOf(movie), refOf(movie)]);
    });
  });

  it('keeps the library file playable when the probe is not ready or the ref is unknown', async () => {
    const pending = build({
      rows: [],
      config: config(),
      episodes: [libraryEpisode()],
      localInfo: new PlayerNotReadyError(refOf(movie), 0),
    });
    const pendingAnswer = await pending.service.forEpisode('19');
    expect(pendingAnswer.mode).toBe('file');
    expect(pendingAnswer.subtitle).toEqual({
      state: 'none',
      source: 'none',
      translated: false,
      track: null,
    });
    expect(pendingAnswer.reason).toContain('subtitle_pending');

    const gone = build({
      rows: [],
      config: config(),
      episodes: [libraryEpisode()],
      localInfo: new PlayerUnknownTorrentError(refOf(movie)),
    });
    const goneAnswer = await gone.service.forEpisode('19');
    expect(goneAnswer.mode).toBe('file');
    expect(goneAnswer.reason).toContain('library_file_unknown');
  });

  it('encodes the real absolute path in base64url, which the player decodes', async () => {
    const { service } = build({ rows: [], config: config(), episodes: [libraryEpisode()] });

    const answer = await service.forEpisode('19');
    const ref = new URL(answer.hls_url ?? '').pathname.split('/')[3] ?? '';

    expect(Buffer.from(ref, 'base64url').toString('utf8')).toBe(realpathSync(movie));
    expect(answer.hls_url).toContain(refOf(movie));
  });

  it('answers file_missing (never live) when the recorded file is gone', async () => {
    const gone = join(root, 'Tokyo Revengers', 'Season 4', 'deleted.mkv');
    const { service } = build({
      rows: [],
      config: config(),
      episodes: [libraryEpisode(gone)],
    });

    const answer = await service.forEpisode('19');

    expect(answer).toMatchObject({ mode: 'none', hash: null, hls_url: null });
    expect(answer.reason).toBe('file_missing');
    expect(answer.mode).not.toBe('live');
  });

  it('never serves a path outside LIBRARY_PATH, even when it exists', async () => {
    const { service } = build({
      rows: [],
      config: config(),
      episodes: [libraryEpisode('/etc/hostname')],
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('none');
    expect(answer.reason).toBe('file_missing');
    expect(answer.hls_url).toBeNull();
  });

  /**
   * T73, the regression the user hit: an imported episode answered `mode:"file"` with the
   * **torrent** URL while the player still carried the finished torrent of its row. The torrent
   * stream is the player's own remux, so it only knows what it has produced (a duration that grew
   * in jumps) and its segmenter never sees the library file's embedded tracks (no English, no PT).
   * The library file is the complete copy: it answers, always, whatever the player still carries.
   */
  it('plays the library file even while the player still carries the finished torrent (T73)', async () => {
    const imported = {
      ...libraryEpisode(),
      // the torrent's own name for the file, which is the index hint `pickIndex` matches
      file: {
        ...libraryFile(movie),
        sourcePath: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p).mkv',
      },
    };
    const { service, player } = build({
      rows: [queueRow({ season: 4, episodes: [6], state: 'imported' })],
      config: config(),
      episodes: [imported],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('file');
    expect(answer.hash).toBeNull();
    expect(answer.file_index).toBeNull();
    expect(answer.hls_url).toBe(
      `https://player.example/hls/local/${refOf(movie)}/master.m3u8?token=secret`,
    );
    expect(answer.hls_url).not.toContain(`/hls/${LOWER_HASH}/`);
    expect(answer.reason).toContain('library_file');
    // The file is probed for its own tracks; the torrent pair is never touched, so the answer
    // cannot name a track of a stream that is not the one being played.
    expect(player.localSubtitleCalls).toEqual([refOf(movie)]);
    expect(player.subtitleCalls).toEqual([]);
    expect(player.translateCalls).toEqual([]);
  });

  it('answers the queue route from the library file of an imported row (T73)', async () => {
    const { service } = build({
      config: config(),
      item: queueRow({ season: 4, episodes: [6], state: 'imported' }),
      files: new Map([[QUEUE_ID, [{ episode: 6, path: movie, size: 471_345_200 }]]]),
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer.mode).toBe('file');
    expect(answer.hash).toBeNull();
    expect(answer.hls_url).toBe(
      `https://player.example/hls/local/${refOf(movie)}/master.m3u8?token=secret`,
    );
    expect(answer.reason).toBe('library_file');
  });

  it('keeps the torrent stream for an episode with no file and a live torrent (T73)', async () => {
    const { service } = build({
      rows: [queueRow({ season: 4, episodes: [3], state: 'downloading' })],
      config: config(),
      episodes: [episode({ id: 19, season: 4, number: 3, hasFile: false, file: null })],
      torrents: [torrent({ percentDone: 0.3 })],
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('live');
    expect(answer.hash).toBe(LOWER_HASH);
    expect(answer.hls_url).toBe(
      `https://player.example/hls/${LOWER_HASH}/2/master.m3u8?token=secret`,
    );
  });

  it('falls back to the library file when the finished torrent was removed from the player', async () => {
    const { service } = build({
      rows: [queueRow({ season: 4, episodes: [6], state: 'imported' })],
      config: config(),
      episodes: [libraryEpisode()],
      torrents: [],
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('file');
    expect(answer.hash).toBeNull();
    expect(answer.hls_url).toContain('/hls/local/');
    expect(answer.reason).toBe('library_file');
  });

  it('leaves a still-downloading row to the torrent branch, even with a file on disk', async () => {
    const { service } = build({
      rows: [queueRow({ season: 4, episodes: [6], state: 'downloading' })],
      config: config(),
      episodes: [libraryEpisode()],
      torrents: [],
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('none');
    expect(answer.reason).toBe('torrent_not_in_player');
    expect(answer.hls_url).toBeNull();
  });

  it('notes player_url_unset when PLAYER_URL is empty but still names the file', async () => {
    const { service } = build({
      rows: [],
      config: config({ PLAYER_URL: '' }),
      episodes: [libraryEpisode()],
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('file');
    expect(answer.hls_url).toBeNull();
    expect(answer.playerUrl).toBe('');
    expect(answer.reason).toBe('library_file,player_url_unset');
  });

  it('keeps no_download for an episode with no file and no queue row', async () => {
    const { service } = build({ rows: [], config: config(), episodes: [episode()] });

    const answer = await service.forEpisode('3');

    expect(answer.reason).toBe('no_download');
  });

  it('answers no_file after a delete even when the player still lists the torrent (T45)', async () => {
    // The file was deleted; the queue row that imported it and the player's torrent list are both
    // history. `has_file` is the only fact that can still say "there is something to play".
    const { service } = build({
      rows: [queueRow({ state: 'imported' })],
      episodes: [episode({ hasFile: false, file: null })],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('3');

    expect(answer).toMatchObject({ mode: 'none', hash: null, hls_url: null });
    expect(answer.reason).toBe('no_file');
  });
});

/**
 * T37 F6 S3 — the player half of `POST …/watch`.
 *
 * The defect the user measured: the queue published the torrent to Transmission and the player
 * never got it, so the screen polled a `mode:"none"` answer forever. These specs pin the four
 * verdicts of `preparePlayback` — already there, added now, refused, unreachable — plus the
 * idempotency that makes a second `watch` cost nothing on either side.
 */
describe('PlayerService — preparing the player for "assistir enquanto baixa" (T37 F6 S3)', () => {
  const MAGNET = `magnet:?xt=urn:btih:${LOWER_HASH}&dn=Yagate+Kimi+ni+Naru`;
  const pending = (): PlayerTorrent => torrent({ files: [], percentDone: 0 });

  const prepare = (overrides: Partial<Parameters<PlayerService['preparePlayback']>[0]> = {}) => ({
    hash: LOWER_HASH,
    magnet: MAGNET,
    episodeId: '3',
    queueItemId: QUEUE_ID,
    title: 'Yagate Kimi ni Naru',
    ...overrides,
  });

  it('leaves a torrent the player already carries alone and answers its playback', async () => {
    const { service, player } = build();

    const outcome = await service.preparePlayback(prepare());

    expect(outcome.status).toBe('present');
    expect(outcome.playback).toMatchObject({ mode: 'live', hash: LOWER_HASH, file_index: 2 });
    // Idempotency, first half: nothing is posted when `GET /api/torrents` already names the hash.
    expect(player.addCalls).toEqual([]);
  });

  it('posts the magnet when the player does not have it, then answers the live playback', async () => {
    const { service, player } = build({ torrents: [] });
    player.onAdd = () => {
      player.torrents = [torrent()];
    };

    const outcome = await service.preparePlayback(prepare());

    expect(outcome.status).toBe('added');
    expect(player.addCalls).toEqual([MAGNET]);
    expect(outcome.playback).toMatchObject({
      mode: 'live',
      hash: LOWER_HASH,
      hls_url: `https://player.example/hls/${LOWER_HASH}/2/master.m3u8?token=secret`,
    });
  });

  it('never adds the same torrent twice: the second call sees it in the list', async () => {
    const { service, player } = build({ torrents: [] });
    player.onAdd = () => {
      player.torrents = [torrent()];
    };

    const first = await service.preparePlayback(prepare());
    const second = await service.preparePlayback(prepare());

    expect(first.status).toBe('added');
    expect(second.status).toBe('present');
    expect(player.addCalls).toEqual([MAGNET]);
  });

  it('counts an add that landed after the POST as accepted, even when the POST said no', async () => {
    const { service, player } = build({ torrents: [] });
    // The player aborted our short timeout (or answered 400 for a magnet it took anyway): only
    // the fresh list can tell, and it does.
    player.addAnswer = false;
    player.onAdd = () => {
      player.torrents = [torrent()];
    };

    const outcome = await service.preparePlayback(prepare());

    expect(outcome.status).toBe('added');
    expect(outcome.playback.mode).toBe('live');
  });

  it('answers mode:none + player_unavailable when the add is refused and the torrent is absent', async () => {
    const { service, player } = build({ torrents: [] });
    player.addAnswer = false;

    const outcome = await service.preparePlayback(prepare());

    expect(outcome.status).toBe('unavailable');
    expect(outcome.playback).toMatchObject({
      // T47: nothing to open is `enabled:false` — the screen must not paint a player without a
      // verified HLS url.
      enabled: false,
      mode: 'none',
      hash: LOWER_HASH,
      hls_url: null,
      reason: 'player_unavailable',
    });
  });

  it('answers mode:none + player_unavailable when the player is down, never a 502', async () => {
    const { service } = build({ torrents: new PlayerUnreachableError('connect ECONNREFUSED') });

    const outcome = await service.preparePlayback(prepare());

    expect(outcome.status).toBe('unavailable');
    expect(outcome.playback.mode).toBe('none');
    expect(outcome.playback.reason).toBe('player_unavailable');
  });

  it('answers magnet_unavailable without asking the player when there is no infohash', async () => {
    const { service, player } = build({ torrents: [] });

    const outcome = await service.preparePlayback(prepare({ hash: null, magnet: null }));

    expect(outcome.status).toBe('magnet_unavailable');
    expect(outcome.playback).toMatchObject({
      mode: 'none',
      hash: null,
      reason: 'magnet_unavailable',
    });
    expect(player.addCalls).toEqual([]);
  });

  it('answers magnet_unavailable when the torrent is missing and no magnet can be built', async () => {
    const { service, player } = build({ torrents: [] });

    const outcome = await service.preparePlayback(prepare({ magnet: null }));

    expect(outcome.status).toBe('magnet_unavailable');
    expect(player.addCalls).toEqual([]);
  });

  it('opens on index 0 ("Aguardando dados") while the player has no file list yet', async () => {
    const harness = build({ torrents: [pending()] });

    const outcome = await harness.service.preparePlayback(prepare());

    expect(outcome.status).toBe('present');
    expect(outcome.playback).toMatchObject({
      mode: 'live',
      hash: LOWER_HASH,
      file_index: 0,
      hls_url: `https://player.example/hls/${LOWER_HASH}/0/master.m3u8?token=secret`,
      playerUrl: 'https://player.example?token=secret',
      subtitle: { state: 'none', source: 'none', translated: false, track: null },
      reason: 'awaiting_data',
    });
    // The torrent is in the list, so nothing was posted for it.
    expect(harness.player.addCalls).toEqual([]);
  });

  it('keeps a just-added torrent live while the player still answers 503 ("not probed yet")', async () => {
    // A file the player is still fetching: `subtitle-info` answers 503, which used to become a 502
    // and would have hidden the very torrent the watch call prepared. It is a note, not an outage.
    const { service } = build({
      torrents: [torrent()],
      info: new PlayerNotReadyError(LOWER_HASH, 2),
    });

    const outcome = await service.preparePlayback(prepare());

    expect(outcome.status).toBe('present');
    expect(outcome.playback).toMatchObject({
      mode: 'live',
      hash: LOWER_HASH,
      file_index: 2,
      subtitle: { state: 'none', source: 'none', translated: false, track: null },
    });
    expect(outcome.playback.reason).toContain('subtitle_pending');
  });

  it('is a 503 player_disabled on a stack with no player, before any read', async () => {
    const { service, player } = build({ config: loadConfig({}) });

    await expect(service.preparePlayback(prepare())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(player.addCalls).toEqual([]);
  });
});

/**
 * T47 — the two halves of "the tracker believes in a file that is not there".
 *
 * The measured defects: (1) after a delete the player opened the old file instantly, because the
 * player still carried the finished torrent and nothing told the api that the library copy was
 * gone; (2) a player that could not open a freshly imported file still left the row "pronto".
 *
 * These specs pin the answers, not the wiring: a removed file is `mode:"none"`, `enabled:false`,
 * `reason:"no_file"` (the T45 answer, kept by the union: `has_file=0` and `removedEpisodes` are the
 * same user action seen from two rows) even while the torrent sits complete in the player, and every
 * probe leaves a verdict the episode list reads until a later probe clears it.
 */
describe('PlayerService — a deleted file never plays, a failed probe is a verdict (T47)', () => {
  const root = mkdtempSync(join(tmpdir(), 'anime-t47-'));

  /** A real file inside `LIBRARY_PATH`, so the library guard accepts it. */
  const stored = (name: string): string => {
    const directory = join(root, name);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'episode.mkv');
    writeFileSync(path, 'video');
    return path;
  };

  /** A path inside `LIBRARY_PATH` that does not exist (the deleted-file case). */
  const gone = (name: string): string => join(root, name, 'episode.mkv');

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const config = (overrides: Record<string, string> = {}): AppConfig =>
    enabledConfig({ LIBRARY_PATH: root, ...overrides });

  const libraryFile = (path: string): EpisodeFile => ({
    id: 77,
    episodeId: 19,
    path,
    sourcePath: path,
    method: 'copy',
    size: 1_200,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-11-13T19:27:31.550Z',
  });

  const storedEpisode = (path: string, overrides: Partial<Episode> = {}): Episode =>
    episode({
      id: 19,
      season: 1,
      number: 3,
      title: 'Ao vivo',
      hasFile: true,
      file: libraryFile(path),
      ...overrides,
    });

  it('answers sem arquivo instead of playing the torrent the player still carries', async () => {
    const { service, player } = build({
      config: config(),
      episodes: [storedEpisode(gone('deleted'), { hasFile: false, file: null })],
      // The row that imported the file records the removal (T25.1), so the api knows the finished
      // torrent below is no longer this episode's file.
      rows: [queueRow({ season: 1, episodes: [3], state: 'imported', removedEpisodes: [3] })],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('19');

    // T45 and T47 agree on this answer: the episode has no library file, so the player's completed
    // torrent is refused with `no_file` (not the recorded-path `file_missing`).
    expect(answer).toMatchObject({
      enabled: false,
      mode: 'none',
      hls_url: null,
      reason: 'no_file',
    });
    // The torrent is complete and right there in the player: the api still never asks the player to
    // serve it, and never probes it for subtitles.
    expect(player.subtitleCalls).toEqual([]);
  });

  it('keeps the live path of a new download after the delete', async () => {
    const { service } = build({
      config: config(),
      episodes: [storedEpisode(gone('redownload'), { hasFile: false, file: null })],
      // A re-grab of the deleted episode: the removal is stamped on the row, and the row itself is
      // the download in flight, which is the half T45 lets through.
      rows: [queueRow({ season: 1, episodes: [3], state: 'downloading', removedEpisodes: [3] })],
      // The same identity, still downloading. Watching while it downloads is the point.
      torrents: [torrent({ percentDone: 0.3 })],
    });

    const answer = await service.forEpisode('19');

    expect(answer.mode).toBe('live');
    expect(answer.enabled).toBe(true);
    expect(answer.hls_url).not.toBeNull();
  });

  it('answers sem arquivo on the queue route when every imported file was removed', async () => {
    const { service } = build({
      config: config(),
      item: { ...queueRow({ state: 'imported', removedEpisodes: [3] }) },
      files: new Map(),
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forQueue(QUEUE_ID);

    expect(answer).toMatchObject({ enabled: false, mode: 'none', reason: 'no_file' });
  });

  it('refuses a finished torrent for a removed episode even while the row is not settled', async () => {
    // The in-flight state of the row only lets a *live* torrent through (T45). A completed one is
    // the old file's copy, so the removal stamp (T47) still refuses it with the same `no_file`.
    const { service, player } = build({
      config: config(),
      episodes: [storedEpisode(gone('settling'), { hasFile: false, file: null })],
      rows: [queueRow({ season: 1, episodes: [3], state: 'queued', removedEpisodes: [3] })],
      torrents: [torrent({ percentDone: 1 })],
    });

    const answer = await service.forEpisode('19');

    expect(answer).toMatchObject({ enabled: false, mode: 'none', reason: 'no_file' });
    expect(player.subtitleCalls).toEqual([]);
  });

  it('never plays a stale file row when the episode says has_file=0', async () => {
    const path = stored('stale-flag');
    const { service, player } = build({
      config: config(),
      episodes: [storedEpisode(path, { hasFile: false })],
      rows: [],
    });

    const answer = await service.forEpisode('19');

    expect(answer).toMatchObject({ enabled: false, mode: 'none', reason: 'no_download' });
    expect(player.localSubtitleCalls).toEqual([]);
  });

  it('records the verdict of a probe the player did not answer, and clears it later', async () => {
    const path = stored('recovers');
    const { service, player } = build({
      config: config(),
      rows: [],
      localInfo: new PlayerUnreachableError('connect ECONNREFUSED'),
    });

    expect(await service.verifyLibraryFile(path)).toEqual({
      ok: false,
      reason: 'player_unreachable',
    });
    expect(service.verdictFor(path)).toEqual({ ok: false, reason: 'player_unreachable' });

    // The player comes back: the same call is the retry, and the verdict it leaves is "ready".
    player.localInfo = { tracks: [], ptbr: false, source: 'none' };
    expect(await service.verifyLibraryFile(path)).toEqual({ ok: true, reason: null });
    expect(service.verdictFor(path)).toEqual({ ok: true, reason: null });
  });

  it('records player_refused for a ref the player answers 404 for', async () => {
    const path = stored('refused');
    const { service } = build({
      config: config(),
      rows: [],
      localInfo: new PlayerUnknownTorrentError('ref'),
    });

    expect(await service.verifyLibraryFile(path)).toEqual({
      ok: false,
      reason: 'player_refused',
    });
    expect(service.verdictFor(path)).toEqual({ ok: false, reason: 'player_refused' });
  });

  it('answers file_missing for a path outside the library, without asking the player', async () => {
    const { service, player } = build({ config: config(), rows: [] });

    expect(await service.verifyLibraryFile('/etc/hostname')).toEqual({
      ok: false,
      reason: 'file_missing',
    });
    expect(player.localSubtitleCalls).toEqual([]);
  });

  it('does not judge a file on a stack with no player (stays unverified, never ready)', async () => {
    const path = stored('no-player');
    const { service, player } = build({
      config: loadConfig({ LIBRARY_PATH: root }),
      rows: [],
    });

    // Spec 58: no probe means no verdict; silence is `unverified`, never a fabricated `ready`.
    expect(await service.verifyLibraryFile(path)).toBeNull();
    expect(service.verdictFor(path)).toBeNull();
    expect(player.localSubtitleCalls).toEqual([]);
  });

  it('forgets the verdict of a file a delete removed', async () => {
    const path = stored('forgotten');
    const { service } = build({
      config: config(),
      rows: [],
      localInfo: new PlayerUnreachableError('down'),
    });

    await service.verifyLibraryFile(path);
    expect(service.verdictFor(path)).not.toBeNull();

    service.forgetFiles([path]);

    expect(service.verdictFor(path)).toBeNull();
  });

  it('drops the cached probe with the verdict, so the next read asks the player again', async () => {
    const path = stored('reprobe');
    const { service, player } = build({
      config: config(),
      rows: [],
      episodes: [storedEpisode(path)],
    });

    await service.forEpisode('19');
    expect(player.localSubtitleCalls).toHaveLength(1);

    service.forgetFiles([path]);
    await service.forEpisode('19');

    expect(player.localSubtitleCalls).toHaveLength(2);
  });

  it('re-probes a failed file on the playback read, which is the retry', async () => {
    const path = stored('retry');
    const { service, player } = build({
      config: config(),
      rows: [],
      episodes: [storedEpisode(path)],
      localInfo: new PlayerUnreachableError('down'),
    });
    await service.verifyLibraryFile(path);
    expect(service.verdictFor(path)).toEqual({ ok: false, reason: 'player_unreachable' });

    // The player is back: the next playback read is the retry the screen offers.
    player.localInfo = { tracks: [], ptbr: false, source: 'none' };
    const answer = await service.forEpisode('19');

    expect(answer).toMatchObject({ enabled: true, mode: 'file' });
    expect(service.verdictFor(path)).toEqual({ ok: true, reason: null });
  });

  it('does not enable a library file the player refused, even with an HLS url it could build (T52)', async () => {
    const path = stored('refused');
    const { service } = build({
      config: config(),
      rows: [],
      episodes: [storedEpisode(path)],
      localInfo: new PlayerUnknownTorrentError('ref'),
    });

    const answer = await service.forEpisode('19');

    // The URL is the one the config builds; the player is the one that said it cannot serve it.
    expect(answer.hls_url).not.toBeNull();
    expect(answer).toMatchObject({ enabled: false, mode: 'file' });
    expect(answer.reason).toContain('player_refused');
  });

  it('enables a library file only after the player confirmed it can open it', async () => {
    const path = stored('verified');
    const { service, player } = build({
      config: config(),
      rows: [],
      episodes: [storedEpisode(path)],
    });

    const answer = await service.forEpisode('19');

    expect(player.localSubtitleCalls).toHaveLength(1);
    expect(answer).toMatchObject({ enabled: true, mode: 'file' });
    expect(service.verdictFor(path)).toEqual({ ok: true, reason: null });
  });

  it('keeps the verdict when the retry does not reach the player', async () => {
    const path = stored('retry-fails');
    const { service } = build({
      config: config(),
      rows: [],
      episodes: [storedEpisode(path)],
      localInfo: new PlayerUnreachableError('still down'),
    });
    await service.verifyLibraryFile(path);

    // The documented 502 of a player that does not answer, and the verdict survives it.
    await expect(service.forEpisode('19')).rejects.toBeInstanceOf(BadGatewayException);
    expect(service.verdictFor(path)).toEqual({ ok: false, reason: 'player_unreachable' });
  });
});

/**
 * T47, the measured defect (w9a): 133 rows of one season answered `hasFile:true` +
 * `playback:"ready"` while `GET …/playback` answered `file_missing` for the very same episode. The
 * two views read different evidence — the list read `verdictFor` (which answered `null`, "never
 * judged", and `playerStateOf` paints that `ready`) while the playback route stat'ed the path — and
 * a file that vanished without a `DELETE` (a wiped pack folder, an emptied mount) could never
 * collect a negative verdict, because `recordVerdict` refuses to file one under a non-existent
 * `mtime`. These pin the two surfaces to one answer, and the "verified minutes ago" reuse.
 */
describe('PlayerService — a file that vanishes behind the api stops being advertised (T47)', () => {
  const root = mkdtempSync(join(tmpdir(), 'anime-t47-gone-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const config = (): AppConfig => enabledConfig({ LIBRARY_PATH: root });

  const stored = (name: string): string => {
    mkdirSync(join(root, name), { recursive: true });
    const path = join(root, name, 'episode.mkv');
    writeFileSync(path, 'video');
    return path;
  };

  const withFile = (path: string): Episode =>
    episode({
      id: 19,
      season: 1,
      number: 3,
      title: 'Ao vivo',
      hasFile: true,
      file: {
        id: 77,
        episodeId: 19,
        path,
        sourcePath: path,
        method: 'copy',
        size: 1_200,
        quality: null,
        releaseGroup: null,
        importedAt: '2026-11-13T19:27:31.550Z',
      },
    });

  it('answers file_missing for a path it cannot resolve, as the playback route does', async () => {
    const path = join(root, 'wiped', 'episode.mkv');
    const { service, player } = build({ config: config(), rows: [] });

    expect(await service.verifyLibraryFile(path)).toEqual({ ok: false, reason: 'file_missing' });
    expect(service.verdictFor(path)).toEqual({ ok: false, reason: 'file_missing' });
    // A file that is not there is a stat, not a question for the player.
    expect(player.localSubtitleCalls).toEqual([]);
  });

  it('stops advertising a verified file the moment it leaves the disk', async () => {
    const path = stored('vanishes');
    const { service, player } = build({
      config: config(),
      rows: [],
      episodes: [withFile(path)],
    });

    // Import time: the player opened it, so the row is genuinely playable and the verdict is kept.
    expect(await service.forEpisode('19')).toMatchObject({ enabled: true, mode: 'file' });
    expect(service.verdictFor(path)).toEqual({ ok: true, reason: null });
    expect(player.localSubtitleCalls).toHaveLength(1);

    // The bytes leave without the DELETE route: no `has_file=0`, no removal stamp, no forget.
    rmSync(path);

    expect((await service.forEpisode('19')).reason).toBe('file_missing');
    // The list reads this, and must not answer "silence" over a file the api cannot vouch for.
    expect(service.verdictFor(path)).toEqual({ ok: false, reason: 'file_missing' });
    // Proven by the stat, not by asking the player again.
    expect(player.localSubtitleCalls).toHaveLength(1);
  });
});

describe('PlayerService — the delete drops the player copy of the file (T52)', () => {
  const root = mkdtempSync(join(tmpdir(), 'anime-t52-'));

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const config = (): AppConfig => enabledConfig({ LIBRARY_PATH: root });

  /** A real file inside `LIBRARY_PATH`, the shape every library file has when it plays. */
  const stored = (name: string): string => {
    const directory = join(root, name);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'episode.mkv');
    writeFileSync(path, 'video');
    return path;
  };

  /** The refs the player was asked to stop, back as the paths they name. */
  const named = (refs: readonly string[]): string[] =>
    refs.map((ref) => Buffer.from(ref, 'base64url').toString('utf8'));

  it('stops the session of the deleted file and reports the stop complete', async () => {
    const path = stored('stopped');
    const { service, player } = build({ config: config(), rows: [] });

    const answer = await service.releaseSessions([path, null, undefined, '']);

    expect(answer).toEqual({ stopped: 1, pending: 0, incomplete: false });
    // One ref per file: the recorded path and its canonical form are the same path here.
    expect(named(player.stoppedSessions)).toEqual([path]);
  });

  it('still offers the recorded path when the file is already unlinked', async () => {
    const path = stored('gone');
    rmSync(path);
    const { service, player } = build({ config: config(), rows: [] });

    await service.releaseSessions([path]);

    expect(named(player.stoppedSessions)).toEqual([path]);
  });

  it('keeps a refused stop pending and clears it when the player answers on the next cycle', async () => {
    const path = stored('pending');
    const { service, player } = build({ config: config(), rows: [] });
    player.stopAnswer = false;

    expect(await service.releaseSessions([path])).toMatchObject({
      stopped: 0,
      pending: 1,
      incomplete: true,
    });

    // Still down: the retry keeps it pending and never throws.
    expect(await service.retryPendingSessions()).toBe(1);

    // The player is back: the next cycle drops it.
    player.stopAnswer = true;
    expect(await service.retryPendingSessions()).toBe(0);
  });

  it('never throws for a player that fails the call, and keeps the stop pending', async () => {
    const path = stored('throwing');
    const { service, player } = build({ config: config(), rows: [] });
    player.stopThrows = true;

    await expect(service.releaseSessions([path])).resolves.toMatchObject({ incomplete: true });
    expect(await service.retryPendingSessions()).toBe(1);
  });
});

describe('playerFileVerdict — the probe outcomes the episode row shows (T47)', () => {
  it('treats a pending probe as no failure and a refused/unanswered one as a failure', () => {
    expect(playerFileVerdict()).toEqual({ ok: true, reason: null });
    // 503 is "not segmented yet", not "cannot open": playback already handles it as a note.
    expect(playerFileVerdict(new PlayerNotReadyError('ref', 0))).toEqual({
      ok: true,
      reason: null,
    });
    expect(playerFileVerdict(new PlayerUnknownTorrentError('ref'))).toEqual({
      ok: false,
      reason: 'player_refused',
    });
    // A 403 outside_library is the same refusal: the player is up and rejects this exact path, so
    // the row must not read it as an outage.
    expect(playerFileVerdict(new PlayerRefusedError('outside_library', '/animes/x.mkv'))).toEqual({
      ok: false,
      reason: 'player_refused',
    });
    expect(playerFileVerdict(new PlayerUnreachableError('boom'))).toEqual({
      ok: false,
      reason: 'player_unreachable',
    });
  });
});

/**
 * The real deployment fault behind `player_refused`: the api mounts the library at `/animes` and the
 * player at `/library`, so the player answers 403 `outside_library` for a ref that is perfectly real
 * on the api's side. The player is up and the file is on disk — a refusal, which used to reach the
 * screen as `player_unreachable`/502 and send the operator after an outage that never happened.
 */
describe('PlayerService — a library path the player refuses is not an outage', () => {
  const root = mkdtempSync(join(tmpdir(), 'anime-refused-'));
  const movie = join(root, 'Animes', 'Tokyo Revengers - S04E06.mkv');
  const imported = episode({
    id: 19,
    season: 4,
    number: 6,
    hasFile: true,
    file: {
      id: 77,
      episodeId: 19,
      path: movie,
      sourcePath: movie,
      method: 'none',
      size: 471_345_200,
      quality: null,
      releaseGroup: null,
      importedAt: '2026-11-13T19:27:31.550Z',
    },
  });

  beforeAll(() => {
    mkdirSync(join(root, 'Animes'), { recursive: true });
    writeFileSync(movie, 'not really a video, but it is a regular file');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names the refusal and the player code, never player_unreachable or a 502', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({ error: 'outside_library', path: '/animes/x.mkv' }),
      } satisfies Partial<Response>),
    );
    const settings = enabledConfig({ LIBRARY_PATH: root });
    const service = new PlayerService(
      settings,
      new PlayerClient(settings),
      new FakeTranslation(),
      new FakeEpisodes(new Map([[19, imported]])) as unknown as EpisodeRepository,
      new FakeQueue() as unknown as QueueRepository,
    );

    const answer = await service.forEpisode('19');

    expect(answer).toMatchObject({ enabled: false, mode: 'file' });
    expect(answer.reason).toContain('player_refused:outside_library');
    expect(service.verdictFor(movie)).toEqual({ ok: false, reason: 'player_refused' });
  });
});
