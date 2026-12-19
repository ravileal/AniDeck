import 'reflect-metadata';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import type { DatabaseContext } from '../db/index.js';
import type { QueueRepository } from '../db/ports.js';
import { ACTIVE_QUEUE_STATES } from '../db/types.js';
import type {
  Episode,
  EpisodeFile,
  NewQueueItem,
  QueueItem,
  QueueState,
  Release,
  Series,
} from '../db/types.js';
import { SeriesService } from '../series/series.service.js';
import { GrabService } from './grab.service.js';
import { OutboxService } from './outbox.service.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { createMemoryOutboxRepository, fixedOutboxClock } from '../../test/queue/outbox-memory.js';

/**
 * S71 journey of a live pack: grab E03, grab E04 onto the same live row, delete the E03
 * library file, grab E05 — measured before/during/after with positive and negative
 * assertions at every point. The GrabService and the episode delete share one fake queue
 * row, so the consistency between them is the observable under test.
 */

const NOW = '2026-11-04T03:00:00.000Z';
const HASH = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const HASH_LOWER = 'abcdef0123456789abcdef0123456789abcdef01';

const release: Release = {
  id: 5,
  seriesId: 1,
  indexer: 'nyaa',
  title: '[Subs] Show pack',
  guid: 'guid-5',
  infoHash: HASH,
  size: 1000,
  seeders: 1,
  category: '1_2',
  parsed: { resolution: '1080p', season: 1, episodes: [3, 4, 5, 6] },
  score: 90,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: NOW,
};

const series: Series = {
  id: 1,
  anilistId: 1,
  malId: null,
  titleRomaji: 'Show',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 6,
  rootFolder: '/library/Show',
  monitored: true,
  autoDownload: false,
  coverImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: NOW,
};

const episodeFile = (
  id: number,
  episodeId: number,
  path: string,
  sourcePath: string,
): EpisodeFile => ({
  id,
  episodeId,
  path,
  sourcePath,
  size: 5,
  quality: '1080p',
  releaseGroup: 'SubsPlease',
  importedAt: NOW,
});

const exists = async (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

interface PublishedCall {
  topic: string;
  payload: Record<string, unknown>;
  key: string;
}

describe('pack wanted journey (S71)', () => {
  it('grab, delete episode, grab again: wanted follows the current row without the deleted episode', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-pack-journey-'));
    const ep3Path = join(directory, 'Show - S01E03.mkv');
    const ep4Path = join(directory, 'Show - S01E04.mkv');
    await writeFile(ep3Path, 'three');
    await writeFile(ep4Path, 'four');
    try {
      const published: PublishedCall[] = [];
      const publisher = {
        publish: async (topic: string, payload: unknown, options: { idempotencyKey: string }) => {
          published.push({
            topic,
            payload: payload as Record<string, unknown>,
            key: options.idempotencyKey,
          });
          return { eventId: 100 + published.length, status: 202 };
        },
      };

      const rows = new Map<string, QueueItem>();
      let createdCount = 0;
      const queue = {
        create: async (input: NewQueueItem): Promise<QueueItem> => {
          createdCount += 1;
          const item = {
            id: input.id ?? `queue-${createdCount}`,
            seriesId: input.seriesId,
            releaseId: input.releaseId ?? null,
            season: input.season ?? 1,
            episodes: [...(input.episodes ?? [])],
            magnet: input.magnet ?? null,
            torrentUrl: input.torrentUrl ?? null,
            infoHash: input.infoHash ?? null,
            state: 'queued',
            attempts: 0,
            lastError: null,
            queuePriority: 0,
            jumpedAt: null,
            createdAt: NOW,
            updatedAt: NOW,
          } as QueueItem;
          rows.set(item.id, item);
          return item;
        },
        findActiveByRelease: async (): Promise<QueueItem | null> => {
          for (const row of rows.values()) {
            if ((ACTIVE_QUEUE_STATES as readonly string[]).includes(row.state)) return row;
          }
          return null;
        },
        findById: async (id: string): Promise<QueueItem | null> => rows.get(id) ?? null,
        findActiveByEpisode: async () => null,
        setEpisodes: async (id: string, episodes: number[]) => {
          const row = rows.get(id);
          if (row === undefined) return null;
          const updated = { ...row, episodes: [...episodes] } as QueueItem;
          rows.set(id, updated);
          return updated;
        },
        transition: async (
          id: string,
          to: QueueState,
          options: { lastError?: string | null } = {},
        ) => {
          const row = rows.get(id);
          if (row === undefined) return null;
          const updated = {
            ...row,
            state: to,
            lastError: options.lastError === undefined ? row.lastError : options.lastError,
          } as QueueItem;
          rows.set(id, updated);
          return updated;
        },
        transitionFrom: async (
          id: string,
          expected: QueueState,
          to: QueueState,
          options: { lastError?: string | null } = {},
        ) => {
          const row = rows.get(id);
          if (row === undefined || row.state !== expected) return null;
          const updated = {
            ...row,
            state: to,
            lastError: options.lastError === undefined ? row.lastError : options.lastError,
          } as QueueItem;
          rows.set(id, updated);
          return updated;
        },
        listTransitions: async () => [],
        list: async (filter?: { state?: QueueState }) =>
          [...rows.values()].filter(
            (row) => filter?.state === undefined || row.state === filter.state,
          ),
        deleteById: async (id: string) => rows.delete(id),
        markDownloadRemoved: async (id: string) => rows.get(id) ?? null,
        unblockInfoHashes: async () => 0,
        unblockSeries: async () => 0,
        clearEpisodeRemoved: async () => 0,
        listBySeriesWithContext: async () =>
          [...rows.values()].map((row) => ({ ...row, seriesTitle: 'Show', release })),
      };

      const episodes: Episode[] = [
        {
          id: 33,
          seriesId: 1,
          season: 1,
          number: 3,
          title: null,
          airDate: null,
          monitored: true,
          hasFile: true,
          file: episodeFile(301, 33, ep3Path, 'Pack/[Subs] Show - S01E03 (1080p).mkv'),
        } as Episode,
        {
          id: 34,
          seriesId: 1,
          season: 1,
          number: 4,
          title: null,
          airDate: null,
          monitored: true,
          hasFile: true,
          file: episodeFile(302, 34, ep4Path, 'Pack/[Subs] Show - S01E04 (1080p).mkv'),
        } as Episode,
        {
          id: 35,
          seriesId: 1,
          season: 1,
          number: 5,
          title: null,
          airDate: null,
          monitored: true,
          hasFile: false,
          file: null,
        } as Episode,
      ];

      const config: AppConfig = loadConfig({ LIBRARY_PATH: directory, ANIME_INPLACE: '0' });
      const database = {
        knex: () => ({
          where: () => ({ first: async () => undefined }),
        }),
        releases: { findById: async () => release },
        series: { findById: async () => series },
        queue,
      } as unknown as DatabaseContext;
      const clock = { wake: async () => undefined } as unknown as TorrentWatchdogClock;
      const grab = new GrabService({
        database,
        publisher: publisher as never,
        clock,
        config,
        outbox: new OutboxService({
          outbox: createMemoryOutboxRepository(queue as unknown as QueueRepository),
          queue: queue as unknown as QueueRepository,
          publisher: publisher as never,
          config,
          clock: fixedOutboxClock(),
        }),
      });
      const seriesService = new SeriesService({
        seriesRepo: { findById: async () => series } as never,
        episodeRepo: {
          listBySeries: async () => episodes,
          removeFile: async (id: number) => {
            const row = episodes.find((entry) => entry.id === id);
            if (row === undefined) return false;
            row.file = null;
            row.hasFile = false;
            return true;
          },
        } as never,
        releaseRepo: { listBySeries: async () => [] } as never,
        queueRepo: queue as unknown as QueueRepository,
        aniList: {} as never,
        publisher: publisher as never,
        config: { libraryPath: directory, downloadsPath: directory } as unknown as AppConfig,
        downloadAll: {
          run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
        } as never,
        playerVerdicts: null,
        playerSessions: null,
        transmission: null,
      } as never);

      const filesSelected = () =>
        published.filter((call) => call.topic === 'download.files-selected');
      const theRow = () => [...rows.values()][0] as QueueItem;

      // ANTES: first grab of E03 narrows the pack to that episode only; the queued payload
      // carries the hash active set (just this row) for the executor's replace selection.
      const first = await grab.grab({ releaseId: 5, season: 1, episodes: [3] });
      expect(first.created).toBe(true);
      expect(first.item.episodes).toEqual([3]);
      expect(filesSelected()).toEqual([]);
      const queued = published.find((call) => call.topic === 'download.queued');
      expect(queued?.payload).toMatchObject({
        episodes: [3],
        narrow_to_episodes: true,
        active_episodes: [3],
      });

      // DURANTE: second grab of E04 on the live row (disjoint sums); the published
      // `episodes` is the full active set of the hash, applied by the executor as replace.
      const second = await grab.grab({ releaseId: 5, season: 1, episodes: [4] });
      expect(second.created).toBe(false);
      expect(second.item.episodes).toEqual([3, 4]);
      expect(theRow().episodes).toEqual([3, 4]);
      expect(filesSelected()).toHaveLength(1);
      expect(filesSelected()[0]?.payload).toEqual({
        download_id: theRow().id,
        info_hash: HASH_LOWER,
        season: 1,
        episodes: [3, 4],
      });
      expect(filesSelected()[0]?.payload).not.toHaveProperty('files');

      // DEPOIS (delete): removing the E03 library file trims the live row, keeps E04's file.
      await seriesService.deleteEpisodeFile(1, 1, 3);
      expect(theRow().episodes).toEqual([4]);
      expect(theRow().episodes).not.toContain(3);
      expect(await exists(ep3Path)).toBe(false);
      expect(episodes.find((entry) => entry.number === 3)?.hasFile).toBe(false);
      expect(await exists(ep4Path)).toBe(true);
      const removed = published.find((call) => call.topic === 'file.removed');
      expect(removed?.payload).toMatchObject({ episodes: [3], torrent_action: 'keep' });

      // DEPOIS (grab E05): the published active set is [4, 5] — the deleted E03 stays out.
      const third = await grab.grab({ releaseId: 5, season: 1, episodes: [5] });
      expect(third.item.episodes).toEqual([4, 5]);
      const last = filesSelected().at(-1);
      expect(last?.payload).toEqual({
        download_id: theRow().id,
        info_hash: HASH_LOWER,
        season: 1,
        episodes: [4, 5],
      });
      expect(last?.payload.episodes as number[]).not.toContain(3);

      // Idempotent: grabbing the row's exact set again is an equal request — no write,
      // no new publish.
      const publishedBefore = filesSelected().length;
      const again = await grab.grab({ releaseId: 5, season: 1, episodes: [4, 5] });
      expect(again.item.episodes).toEqual([4, 5]);
      expect(filesSelected()).toHaveLength(publishedBefore);

      // A proper-subset request narrows the row (and the published active set) to it.
      const narrowed = await grab.grab({ releaseId: 5, season: 1, episodes: [4] });
      expect(narrowed.item.episodes).toEqual([4]);
      expect(theRow().episodes).toEqual([4]);
      expect(filesSelected().at(-1)?.payload).toMatchObject({ episodes: [4] });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
