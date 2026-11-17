import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem, QueueState } from '../db/types.js';
import type { PlaybackDto } from '../player/dto/playback.dto.js';
import type { PlayerService, PreparePlaybackInput } from '../player/player.service.js';
import type { ReleasesService } from '../releases/releases.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import type { GrabService } from '../queue/grab.service.js';
import type { EpisodeDto } from '../series/series.dto.js';
import type { SeriesService } from '../series/series.service.js';
import { WatchService } from './watch.service.js';

/**
 * T37 F5/F6 — "assistir enquanto baixa" (POST …/watch).
 *
 * The answers pinned here: an episode that already plays (or already has a file) comes back 200
 * **without** a grab, an episode with nothing playable is grabbed and comes back 202 with the new
 * queue item, and a number the season does not have is a 404 before any indexer is touched. On top
 * of that, every path that has no file must hand the torrent to the player (T37 F6 S3): which
 * magnet it sends, the identity it names, and the fact that a player which cannot be reached costs
 * a reason instead of the answer.
 */

const playback = (mode: PlaybackDto['mode'] = 'live'): PlaybackDto => ({
  enabled: true,
  mode,
  hash: 'hash123',
  file_index: 0,
  title: 'Show - 01',
  hls_url: 'http://player.test/hls/hash123/0/master.m3u8?token=tok',
  subtitle: { state: 'live', source: 'none', translated: true, track: null },
  playerUrl: 'http://player.test/?token=tok',
  playerBaseUrl: 'http://player.test',
  playerToken: 'tok',
});

const episode = (overrides: Partial<EpisodeDto> = {}): EpisodeDto => ({
  id: 11,
  seriesId: 1,
  season: 1,
  number: 3,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  watched: false,
  file: null,
  status: 'ready',
  aired: true,
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  ...overrides,
});

const release = (overrides: Partial<ReleaseDto> = {}): ReleaseDto => ({
  id: 5,
  seriesId: 1,
  indexer: 'nyaa',
  title: '[G] Show - 03 (1080p) [PT-BR]',
  guid: 'g-5',
  infoHash: 'hash123',
  size: 100,
  seeders: 9,
  category: null,
  parsed: { season: 1, episodes: [3], isSeasonPack: false } as never,
  score: 10,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-11-13T00:00:00.000Z',
  ...overrides,
});

interface Recorder {
  grabbed: unknown[];
  /** Every `preparePlayback` call, in order — the player half of the route (T37 F6 S3). */
  prepared: PreparePlaybackInput[];
  /** `forEpisode`/`forQueue` reads (only the library-file path still goes through them). */
  playbackFor: string[];
  /** Episodes whose stopwatch the route re-armed (T53: an explicit download re-monitors). */
  monitored: { seriesId: number; season: number; number: number }[];
}

const build = (
  options: {
    episodes?: EpisodeDto[];
    releases?: ReleaseDto[];
    queueItemId?: string;
    /** Answer of the player's `preparePlayback`; defaults to "the player took the magnet". */
    prepared?: { status: string; playback: PlaybackDto };
    /** Magnet the queue row carries (`null` for a row that has none, e.g. a TokyoTosho grab). */
    rowMagnet?: string | null;
    row?: QueueItem | null;
  } = {},
) => {
  const record: Recorder = { grabbed: [], prepared: [], playbackFor: [], monitored: [] };
  const list = options.episodes ?? [episode()];
  const queueItemId = options.queueItemId ?? 'q-new';
  const answer = options.prepared ?? { status: 'added', playback: playback() };

  const series = {
    listEpisodes: async (): Promise<EpisodeDto[]> => list,
    updateEpisode: async (
      seriesId: number,
      season: number,
      number: number,
    ): Promise<EpisodeDto> => {
      record.monitored.push({ seriesId, season, number });
      const row = list.find((item) => item.season === season && item.number === number);
      return row === undefined ? episode() : { ...row, monitored: true };
    },
  } as unknown as SeriesService;
  const player = {
    forEpisode: async (id: string): Promise<PlaybackDto> => {
      record.playbackFor.push(`episode:${id}`);
      return playback();
    },
    forQueue: async (id: string): Promise<PlaybackDto> => {
      record.playbackFor.push(`queue:${id}`);
      return playback('none');
    },
    preparePlayback: async (
      input: PreparePlaybackInput,
    ): Promise<{ status: string; playback: PlaybackDto }> => {
      record.prepared.push(input);
      return answer;
    },
  } as unknown as PlayerService;
  const releases = {
    list: async (): Promise<ReleaseDto[]> => options.releases ?? [release()],
  } as unknown as ReleasesService;
  const grabs = {
    grab: async (input: unknown) => {
      record.grabbed.push(input);
      return { item: { id: queueItemId }, created: true };
    },
  } as unknown as GrabService;
  const queue = {
    findById: async (id: string): Promise<QueueItem | null> =>
      options.row === undefined
        ? ({
            id,
            magnet:
              options.rowMagnet === undefined ? 'magnet:?xt=urn:btih:hash123' : options.rowMagnet,
          } as QueueItem)
        : options.row,
  } as unknown as QueueRepository;

  return { service: new WatchService(series, player, releases, grabs, queue), record };
};

const watchOf = async (harness: ReturnType<typeof build>) => harness.service.watch(1, 1, 3);

describe('WatchService', () => {
  it('answers 200 without grabbing when the episode already has a file', async () => {
    const harness = build({
      episodes: [
        episode({
          hasFile: true,
          status: 'imported',
          file: {
            id: 1,
            episodeId: 11,
            path: '/animes/Show/EP03.mkv',
            size: 10,
            quality: null,
            releaseGroup: null,
            importedAt: '2026-11-13T00:00:00.000Z',
          },
          download: { queueItemId: 'q-old', state: 'imported', infoHash: 'hash123' },
        }),
      ],
    });

    const outcome = await watchOf(harness);

    expect(outcome.status).toBe(200);
    expect(outcome.body.queueItemId).toBe('q-old');
    expect(outcome.body.playback.mode).toBe('live');
    expect(harness.record.grabbed).toEqual([]);
    // A file is served from its path: the player is never asked for a torrent.
    expect(harness.record.prepared).toEqual([]);
    // Played by episode id, the route that also understands a library file.
    expect(harness.record.playbackFor).toEqual(['episode:11']);
  });

  it.each<QueueState>(['queued', 'published', 'downloading'])(
    'answers 200 without a second queue item while the row is %s',
    async (state) => {
      const harness = build({
        episodes: [episode({ download: { queueItemId: 'q-live', state, infoHash: 'hash123' } })],
      });

      const outcome = await watchOf(harness);

      expect(outcome.status).toBe(200);
      expect(outcome.body.queueItemId).toBe('q-live');
      expect(harness.record.grabbed).toEqual([]);
    },
  );

  /**
   * T53, the measured complaint: the row that imported an episode stays behind after its file is
   * deleted, and treating it as "already queued" answered 200 with a row that would never produce a
   * file again — downloading the episode a second time was impossible. A settled row is not a
   * download in flight, so the episode is grabbed again.
   */
  it.each<QueueState>(['imported', 'importing', 'failed', 'cancelled', 'swapped'])(
    'grabs again when the only row is the settled %s and the episode has no file',
    async (state) => {
      const harness = build({
        episodes: [episode({ download: { queueItemId: 'q-dead', state, infoHash: 'hash123' } })],
      });

      const outcome = await watchOf(harness);

      expect(outcome.status).toBe(202);
      expect(harness.record.grabbed).toEqual([{ releaseId: 5 }]);
      expect(outcome.body.queueItemId).toBe('q-new');
    },
  );

  it('answers 202 with the new queue item and the playback after a grab', async () => {
    const harness = build();

    const outcome = await harness.service.watch(1, 1, 3, '192.168.1.12:8481');

    expect(outcome.status).toBe(202);
    expect(outcome.body.queueItemId).toBe('q-new');
    expect(outcome.body.playback).toEqual(playback());
    expect(harness.record.grabbed).toEqual([{ releaseId: 5 }]);
  });

  it('narrows a pack claim to the episode being watched', async () => {
    const harness = build({
      releases: [
        release({
          parsed: { season: 1, episodes: [1, 2, 3, 4], isSeasonPack: true } as never,
        }),
      ],
    });

    await watchOf(harness);

    expect(harness.record.grabbed).toEqual([{ releaseId: 5, episodes: [3] }]);
  });

  it('names the queue route for a synthetic row (no id to play by episode)', async () => {
    const harness = build({ episodes: [episode({ id: null, synthetic: true })] });

    await watchOf(harness);

    expect(harness.record.prepared[0]?.episodeId).toBeNull();
    expect(harness.record.prepared[0]?.queueItemId).toBe('q-new');
  });

  /**
   * T53: `409 not_monitored` used to make "baixar e assistir" refuse an episode the user had
   * unmonitored, while the library card's `Baixar` ignored the same flag — two verbs, two answers
   * for one situation. An explicit download is the user's decision: the episode is monitored again
   * and the grab proceeds.
   */
  it('re-monitors an unmonitored episode and grabs it instead of refusing (T53)', async () => {
    const harness = build({
      episodes: [episode({ monitored: false, download: null })],
    });

    const outcome = await watchOf(harness);

    expect(outcome.status).toBe(202);
    expect(harness.record.monitored).toEqual([{ seriesId: 1, season: 1, number: 3 }]);
    expect(harness.record.grabbed).toEqual([{ releaseId: 5 }]);
    expect(outcome.body.queueItemId).toBe('q-new');
  });

  it('grabs an unmonitored synthetic row without inventing a write for it', async () => {
    const harness = build({
      episodes: [episode({ id: null, synthetic: true, monitored: false, download: null })],
    });

    const outcome = await watchOf(harness);

    expect(outcome.status).toBe(202);
    expect(harness.record.monitored).toEqual([]);
    expect(harness.record.grabbed).toEqual([{ releaseId: 5 }]);
  });

  it('writes nothing when an unmonitored episode has no release to grab', async () => {
    // The flag follows a download that happened; a 404 `no_release` is not a reason to flip it.
    const harness = build({
      episodes: [episode({ monitored: false, download: null })],
      releases: [],
    });

    await expect(watchOf(harness)).rejects.toMatchObject({ response: { error: 'no_release' } });
    expect(harness.record.monitored).toEqual([]);
  });

  it('answers 404 for an episode the season does not have, before touching the indexers', async () => {
    const harness = build({ episodes: [episode({ number: 1 })] });

    await expect(harness.service.watch(1, 1, 99)).rejects.toBeInstanceOf(NotFoundException);
    expect(harness.record.grabbed).toEqual([]);
    expect(harness.record.prepared).toEqual([]);
  });

  it('answers 404 no_release when nothing accepted covers the episode', async () => {
    const harness = build({ releases: [] });

    await expect(harness.service.watch(1, 1, 3)).rejects.toMatchObject({
      response: { error: 'no_release' },
    });
    expect(harness.record.grabbed).toEqual([]);
  });
});

describe('WatchService — the player half (T37 F6 S3)', () => {
  it('hands the row magnet to the player on a fresh grab, with the identity of the episode', async () => {
    const harness = build();

    const outcome = await harness.service.watch(1, 1, 3, '192.168.1.12:8481');

    expect(outcome.status).toBe(202);
    expect(harness.record.prepared).toHaveLength(1);
    expect(harness.record.prepared[0]).toMatchObject({
      hash: 'hash123',
      episodeId: '11',
      queueItemId: 'q-new',
      title: '[G] Show - 03 (1080p) [PT-BR]',
      origin: '192.168.1.12:8481',
    });
    // The row's own magnet, plus the announce URLs the player needs to find peers at all.
    expect(harness.record.prepared[0]?.magnet).toContain('xt=urn:btih:hash123');
    expect(harness.record.prepared[0]?.magnet).toContain('tr=');
  });

  it('builds the magnet from the infohash when the row carries none', async () => {
    const harness = build({ rowMagnet: null });

    await watchOf(harness);

    const magnet = harness.record.prepared[0]?.magnet ?? '';
    expect(magnet.startsWith('magnet:?xt=urn:btih:hash123')).toBe(true);
    expect(magnet).toContain(`dn=${encodeURIComponent('[G] Show - 03 (1080p) [PT-BR]')}`);
    expect(magnet).toContain('tr=');
  });

  it('prepares the player for a row that already exists, without a second queue item', async () => {
    const harness = build({
      episodes: [
        episode({ download: { queueItemId: 'q-live', state: 'published', infoHash: 'hash123' } }),
      ],
    });

    const outcome = await watchOf(harness);

    expect(outcome.status).toBe(200);
    expect(outcome.body.queueItemId).toBe('q-live');
    expect(harness.record.grabbed).toEqual([]);
    expect(harness.record.prepared[0]).toMatchObject({
      hash: 'hash123',
      queueItemId: 'q-live',
      episodeId: '11',
    });
  });

  it('still answers 202 with mode:none and a reason when the player is unreachable', async () => {
    const harness = build({
      prepared: {
        status: 'unavailable',
        playback: {
          ...playback('none'),
          hash: 'hash123',
          hls_url: null,
          reason: 'player_unavailable',
        },
      },
    });

    const outcome = await harness.service.watch(1, 1, 3);

    expect(outcome.status).toBe(202);
    expect(outcome.body.queueItemId).toBe('q-new');
    expect(outcome.body.playback.mode).toBe('none');
    expect(outcome.body.playback.reason).toBe('player_unavailable');
    // The grab is real: the download was queued even though the player said nothing.
    expect(harness.record.grabbed).toEqual([{ releaseId: 5 }]);
  });

  it('sends a null magnet when the release has no infohash, keeping the reason honest', async () => {
    const harness = build({
      releases: [release({ infoHash: null, guid: 'https://feed.test/download/9.torrent' })],
      rowMagnet: null,
      prepared: {
        status: 'magnet_unavailable',
        playback: { ...playback('none'), hash: null, hls_url: null, reason: 'magnet_unavailable' },
      },
    });

    const outcome = await watchOf(harness);

    expect(harness.record.prepared[0]).toMatchObject({ hash: null, magnet: null });
    expect(outcome.status).toBe(202);
    expect(outcome.body.playback).toMatchObject({ mode: 'none', reason: 'magnet_unavailable' });
  });
});
