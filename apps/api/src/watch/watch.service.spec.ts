import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { QueueState } from '../db/types.js';
import type { PlaybackDto } from '../player/dto/playback.dto.js';
import type { PlayerService } from '../player/player.service.js';
import type { ReleasesService } from '../releases/releases.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import type { GrabService } from '../queue/grab.service.js';
import type { EpisodeDto } from '../series/series.dto.js';
import type { SeriesService } from '../series/series.service.js';
import { WatchService } from './watch.service.js';

/**
 * T37 F5 — "assistir enquanto baixa" (POST …/watch).
 *
 * The three answers are what is pinned here: an episode that already plays (or is already queued)
 * must come back 200 **without** a grab, an episode with nothing playable must be grabbed and come
 * back 202 with the new queue item, and a number the season does not have must be a 404 before any
 * indexer is touched. The playback body is the player service's own answer, so it is faked here.
 */

const playback = (mode: PlaybackDto['mode'] = 'live'): PlaybackDto => ({
  enabled: true,
  mode,
  hash: 'hash123',
  file_index: 0,
  title: 'Show - 01',
  hls_url: 'http://player.test/hls/hash123/0/master.m3u8?token=tok',
  subtitle: { state: 'live', source: 'none' },
  playerUrl: 'http://player.test/?token=tok',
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
  playbackFor: string[];
}

const build = (
  options: {
    episodes?: EpisodeDto[];
    releases?: ReleaseDto[];
    queueItemId?: string;
  } = {},
) => {
  const record: Recorder = { grabbed: [], playbackFor: [] };
  const list = options.episodes ?? [episode()];
  const queueItemId = options.queueItemId ?? 'q-new';

  const series = {
    listEpisodes: async (): Promise<EpisodeDto[]> => list,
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

  return { service: new WatchService(series, player, releases, grabs), record };
};

describe('WatchService', () => {
  it('answers 200 without grabbing when the episode already has a file', async () => {
    const { service, record } = build({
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

    const outcome = await service.watch(1, 1, 3);

    expect(outcome.status).toBe(200);
    expect(outcome.body.queueItemId).toBe('q-old');
    expect(outcome.body.playback.mode).toBe('live');
    expect(record.grabbed).toEqual([]);
    // Played by episode id, the route that also understands a library file.
    expect(record.playbackFor).toEqual(['episode:11']);
  });

  it.each<QueueState>(['queued', 'published', 'downloading', 'importing', 'imported'])(
    'answers 200 without a second queue item while the row is %s',
    async (state) => {
      const { service, record } = build({
        episodes: [episode({ download: { queueItemId: 'q-live', state, infoHash: 'hash123' } })],
      });

      const outcome = await service.watch(1, 1, 3);

      expect(outcome.status).toBe(200);
      expect(outcome.body.queueItemId).toBe('q-live');
      expect(record.grabbed).toEqual([]);
    },
  );

  it.each<QueueState>(['failed', 'cancelled', 'swapped'])(
    'grabs again when the only row is the terminal %s',
    async (state) => {
      const { service, record } = build({
        episodes: [episode({ download: { queueItemId: 'q-dead', state, infoHash: 'hash123' } })],
      });

      const outcome = await service.watch(1, 1, 3);

      expect(outcome.status).toBe(202);
      expect(record.grabbed).toEqual([{ releaseId: 5 }]);
      expect(outcome.body.queueItemId).toBe('q-new');
    },
  );

  it('answers 202 with the new queue item and the playback after a grab', async () => {
    const { service, record } = build();

    const outcome = await service.watch(1, 1, 3, '192.168.1.12:8481');

    expect(outcome.status).toBe(202);
    expect(outcome.body.queueItemId).toBe('q-new');
    expect(outcome.body.playback).toEqual(playback());
    expect(record.grabbed).toEqual([{ releaseId: 5 }]);
    expect(record.playbackFor).toEqual(['episode:11']);
  });

  it('narrows a pack claim to the episode being watched', async () => {
    const { service, record } = build({
      releases: [
        release({
          parsed: { season: 1, episodes: [1, 2, 3, 4], isSeasonPack: true } as never,
        }),
      ],
    });

    await service.watch(1, 1, 3);

    expect(record.grabbed).toEqual([{ releaseId: 5, episodes: [3] }]);
  });

  it('asks the queue route for a synthetic row (no id to play by episode)', async () => {
    const { service, record } = build({
      episodes: [episode({ id: null, synthetic: true })],
    });

    const outcome = await service.watch(1, 1, 3);

    expect(outcome.status).toBe(202);
    expect(record.playbackFor).toEqual(['queue:q-new']);
  });

  it('answers 404 for an episode the season does not have, before touching the indexers', async () => {
    const { service, record } = build({ episodes: [episode({ number: 1 })] });

    await expect(service.watch(1, 1, 99)).rejects.toBeInstanceOf(NotFoundException);
    expect(record.grabbed).toEqual([]);
  });

  it('answers 404 no_release when nothing accepted covers the episode', async () => {
    const { service, record } = build({ releases: [] });

    await expect(service.watch(1, 1, 3)).rejects.toMatchObject({
      response: { error: 'no_release' },
    });
    expect(record.grabbed).toEqual([]);
  });
});
