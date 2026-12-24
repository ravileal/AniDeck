import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { QueueRepository } from '../db/ports.js';
import type { NewQueueItem, PrepareState, QueueItem, QueuePhase, QueueState } from '../db/types.js';
import type { PlaybackDto } from '../player/dto/playback.dto.js';
import type { PlayerService, PreparePlaybackInput } from '../player/player.service.js';
import type { ReleasesService } from '../releases/releases.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import type { GrabService } from '../queue/grab.service.js';
import type { EpisodeDto } from '../series/series.dto.js';
import type { SeriesService } from '../series/series.service.js';
import { WatchPreparer } from './watch.preparer.js';
import { WatchReleaseSelector } from './watch.select.js';
import { WatchService } from './watch.service.js';

/**
 * T71 — the submission that never waits on the player.
 *
 * The defect being pinned: `POST …/watch` used to run the whole player chain inside the request
 * (`listTorrents`, `addTorrent` — which the player may only answer after a minute of metadata —
 * `listTorrents` again, then the playback), so the web client's 30 s budget expired, the UI printed
 * "Sem conexão com o tracker / signal is aborted without reason", and playback worked afterwards
 * because the server had finished the add.
 *
 * What the tests below hold:
 *
 * - a **hung player** still gets a 202 in the same tick, with the row in `preparing` and no error;
 * - the phase flips to `ready` (read as `downloading`) by itself when the player resolves;
 * - a player that fails writes `failed` + the reason on the row instead of failing the request;
 * - an episode that already plays is still answered from the library file, with no grab;
 * - a download already in flight is answered from the row, and the player is engaged in the
 *   background instead of inside the request.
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
  /** Every phase write on a row, in order — what the screens read as `phase` (T71). */
  phases: { id: string; state: PrepareState; error: string | null }[];
  /** `release` list calls, so the stored-first rule is provable. */
  listed: { refresh: boolean }[];
}

/** A player answer that never comes until the test says so — the measured ~4 s+ add. */
const deferredPlayer = () => {
  let resolve: (status: string) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const answer = new Promise<string>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return {
    answer,
    resolve: (status = 'added') => resolve(status),
    reject: (error: unknown) => reject(error),
  };
};

const build = (
  options: {
    episodes?: EpisodeDto[];
    releases?: ReleaseDto[];
    /** Rows the stored read answers; defaults to none (a fresh grab). */
    refreshed?: ReleaseDto[];
    queueItemId?: string;
    /** Answer of the player's `preparePlayback`; defaults to "the player took the magnet". */
    prepared?: { status: string; playback: PlaybackDto } | Promise<string>;
    /** Magnet the queue row carries (`null` for a row that has none, e.g. a TokyoTosho grab). */
    rowMagnet?: string | null;
    row?: QueueItem | null;
  } = {},
) => {
  const record: Recorder = {
    grabbed: [],
    prepared: [],
    playbackFor: [],
    monitored: [],
    phases: [],
    listed: [],
  };
  const list = options.episodes ?? [episode()];
  const queueItemId = options.queueItemId ?? 'q-new';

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
    preparePlayback: async (input: PreparePlaybackInput): Promise<unknown> => {
      record.prepared.push(input);
      if (options.prepared !== undefined) {
        if (options.prepared instanceof Promise) {
          const status = await options.prepared;
          return { status, playback: playback() };
        }
        return options.prepared;
      }
      return { status: 'added', playback: playback() };
    },
  } as unknown as PlayerService;

  const releases = {
    list: async (_seriesId: number, query: { refresh: boolean }): Promise<ReleaseDto[]> => {
      record.listed.push({ refresh: query.refresh });
      if (!query.refresh) return options.releases ?? [release()];
      return options.refreshed ?? options.releases ?? [release()];
    },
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
            prepareState: null,
          } as QueueItem)
        : options.row,
    markPrepareState: async (
      id: string,
      state: PrepareState,
      error: string | null = null,
    ): Promise<QueueItem> => {
      record.phases.push({ id, state, error });
      return { id, prepareState: state, prepareError: error } as QueueItem;
    },
    create: async (input: NewQueueItem): Promise<QueueItem> =>
      ({ id: 'q-new', ...input }) as QueueItem,
  } as unknown as QueueRepository;

  const preparer = new WatchPreparer(player, queue);
  return {
    service: new WatchService(
      { series, player, grabs, queue, preparer },
      new WatchReleaseSelector(releases),
    ),
    preparer,
    record,
  };
};

/** The phase a pipeline state reads as when nothing prepared the row (T71's mapping). */
const phaseOf = (state: QueueState): QueuePhase =>
  state === 'published' || state === 'queued' ? 'queued' : state;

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
          download: {
            queueItemId: 'q-old',
            state: 'imported',
            infoHash: 'hash123',
            phase: 'imported',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });

    const outcome = await watchOf(harness);

    expect(outcome.status).toBe(200);
    expect(outcome.body.queueItemId).toBe('q-old');
    expect(outcome.body.playback?.mode).toBe('live');
    expect(outcome.body.state).toBe('imported');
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
        episodes: [
          episode({
            download: {
              queueItemId: 'q-live',
              state,
              infoHash: 'hash123',
              phase: state === 'downloading' ? 'downloading' : 'queued',
              prepareError: null,
              lastError: null,
              jumpedAt: null,
            },
          }),
        ],
      });

      const outcome = await watchOf(harness);

      expect(outcome.status).toBe(200);
      expect(outcome.body.queueItemId).toBe('q-live');
      // The row is the answer: nothing is grabbed and nothing is awaited.
      expect(outcome.body.playback).toBeNull();
      expect(harness.record.grabbed).toEqual([]);
    },
  );

  it('re-grabs instead of resuming a row whose torrent was removed by a delete', async () => {
    const removedAt = '2026-12-08T12:00:00.000Z';
    const removed = {
      id: 'q-removed',
      magnet: 'magnet:?xt=urn:btih:hash123',
      prepareState: null,
      downloadRemovedAt: removedAt,
    } as QueueItem;
    const harness = build({
      episodes: [
        episode({
          download: {
            queueItemId: 'q-removed',
            state: 'published',
            infoHash: 'hash123',
            phase: 'queued',
            prepareError: null,
            lastError: 'torrent_removed',
            jumpedAt: null,
          },
        }),
      ],
      row: removed,
    });

    // ANTES: the episode still names the old row, but that row carries the removal stamp.
    expect(removed.downloadRemovedAt).toBe(removedAt);
    expect(harness.record.grabbed).toEqual([]);

    const outcome = await watchOf(harness);
    await harness.preparer.whenIdle();

    // DEPOIS: a fresh grab answers 202 and only the new row is ever prepared or written.
    expect(outcome.status).toBe(202);
    expect(outcome.body.queueItemId).toBe('q-new');
    expect(outcome.body.state).toBe('preparing');
    expect(harness.record.grabbed).toEqual([{ releaseId: 5, season: 1 }]);
    expect(harness.record.prepared.map((input) => input.queueItemId)).toEqual(['q-new']);
    // Negative: no preparation and no phase write went to the retired row.
    expect(harness.record.prepared.some((input) => input.queueItemId === 'q-removed')).toBe(false);
    expect(harness.record.phases.some((phase) => phase.id === 'q-removed')).toBe(false);
    expect(harness.record.phases.every((phase) => phase.id === 'q-new')).toBe(true);
  });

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
        episodes: [
          episode({
            download: {
              queueItemId: 'q-dead',
              state,
              infoHash: 'hash123',
              phase: phaseOf(state),
              prepareError: null,
              lastError: null,
              jumpedAt: null,
            },
          }),
        ],
      });

      const outcome = await watchOf(harness);

      expect(outcome.status).toBe(202);
      expect(harness.record.grabbed).toEqual([{ releaseId: 5, season: 1 }]);
      expect(outcome.body.queueItemId).toBe('q-new');
    },
  );

  it('answers 202 with the new row already in preparing, before the player says anything', async () => {
    const harness = build();

    const outcome = await harness.service.watch(1, 1, 3, '192.168.1.12:8481');

    expect(outcome.status).toBe(202);
    expect(outcome.body).toEqual({
      queueItemId: 'q-new',
      state: 'preparing',
      playback: null,
      reason: null,
    });
    expect(harness.record.grabbed).toEqual([{ releaseId: 5, season: 1 }]);
    // The phase is durable on the row before the response leaves.
    expect(harness.record.phases[0]).toEqual({ id: 'q-new', state: 'preparing', error: null });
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

    expect(harness.record.grabbed).toEqual([{ releaseId: 5, episodes: [3], season: 1 }]);
  });

  it('passes the route season to a single-episode grab', async () => {
    const harness = build({ episodes: [episode({ season: 2 })] });

    await harness.service.watch(1, 2, 3);

    expect(harness.record.grabbed).toEqual([{ releaseId: 5, season: 2 }]);
  });

  it('passes the route season to a pack grab', async () => {
    const harness = build({
      episodes: [episode({ season: 2 })],
      releases: [
        release({
          parsed: { season: 1, episodes: [1, 2, 3, 4], isSeasonPack: true } as never,
        }),
      ],
    });

    await harness.service.watch(1, 2, 3);

    expect(harness.record.grabbed).toEqual([{ releaseId: 5, episodes: [3], season: 2 }]);
  });

  it('selects from the stored rows and never searches the indexers for a known episode', async () => {
    const harness = build();

    await watchOf(harness);

    // One read, no refresh: the indexer search measured ~20 s on this stack and would alone break
    // the sub-second submission.
    expect(harness.record.listed).toEqual([{ refresh: false }]);
  });

  it('searches once when no stored row covers the episode', async () => {
    const harness = build({ releases: [], refreshed: [release()] });

    const outcome = await watchOf(harness);

    expect(outcome.status).toBe(202);
    expect(harness.record.listed).toEqual([{ refresh: false }, { refresh: true }]);
  });

  it('names the queue route for a synthetic row (no id to play by episode)', async () => {
    const harness = build({ episodes: [episode({ id: null, synthetic: true })] });

    await watchOf(harness);
    await harness.preparer.whenIdle();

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
    expect(harness.record.grabbed).toEqual([{ releaseId: 5, season: 1 }]);
    expect(outcome.body.queueItemId).toBe('q-new');
  });

  it('grabs an unmonitored synthetic row without inventing a write for it', async () => {
    const harness = build({
      episodes: [episode({ id: null, synthetic: true, monitored: false, download: null })],
    });

    const outcome = await watchOf(harness);

    expect(outcome.status).toBe(202);
    expect(harness.record.monitored).toEqual([]);
    expect(harness.record.grabbed).toEqual([{ releaseId: 5, season: 1 }]);
  });

  it('writes nothing when an unmonitored episode has no release to grab', async () => {
    // The flag follows a download that happened; a 404 `no_release` is not a reason to flip it.
    const harness = build({
      episodes: [episode({ monitored: false, download: null })],
      releases: [],
      refreshed: [],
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
    const harness = build({ releases: [], refreshed: [] });

    await expect(harness.service.watch(1, 1, 3)).rejects.toMatchObject({
      response: { error: 'no_release' },
    });
    expect(harness.record.grabbed).toEqual([]);
  });
});

describe('WatchService — the background preparation (T71)', () => {
  /**
   * The measured complaint, as a test: the player's add takes longer than the web client's whole
   * 30 s budget. The submission must answer anyway, and the row must say `preparing` until the add
   * finishes — not fail, and not carry an abort.
   */
  it('answers 202 immediately with preparing while the player add hangs, then flips to ready', async () => {
    const player = deferredPlayer();
    const harness = build({ prepared: player.answer });

    const startedAt = Date.now();
    const outcome = await watchOf(harness);
    const elapsed = Date.now() - startedAt;

    // The request never awaited the player: it answered while the add was still open.
    expect(outcome.status).toBe(202);
    expect(outcome.body.state).toBe('preparing');
    expect(outcome.body.playback).toBeNull();
    expect(elapsed).toBeLessThan(1_000);
    expect(harness.record.prepared).toHaveLength(1);
    expect(harness.preparer.isPreparing('q-new')).toBe(true);
    // `preparing` is the last phase written: nothing has failed while the add is open.
    expect(harness.record.phases.at(-1)).toEqual({
      id: 'q-new',
      state: 'preparing',
      error: null,
    });

    // ... and well past the client's budget, the player finally answers.
    player.resolve('added');
    await harness.preparer.whenIdle();

    expect(harness.record.phases.at(-1)).toEqual({ id: 'q-new', state: 'ready', error: null });
    expect(harness.preparer.isPreparing('q-new')).toBe(false);
  });

  it('records failed with the player reason instead of failing the request', async () => {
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

    const outcome = await watchOf(harness);
    expect(outcome.status).toBe(202);
    expect(outcome.body.state).toBe('preparing');

    await harness.preparer.whenIdle();

    expect(harness.record.phases.at(-1)).toEqual({
      id: 'q-new',
      state: 'failed',
      error: 'player_unavailable',
    });
  });

  it('records failed when the player is disabled outright', async () => {
    const harness = build();
    const service = harness.service as unknown as {
      deps: { player: { preparePlayback: unknown } };
    };
    service.deps.player.preparePlayback = async () => {
      throw new Error('player_disabled');
    };

    await watchOf(harness);
    await harness.preparer.whenIdle();

    expect(harness.record.phases.at(-1)).toEqual({
      id: 'q-new',
      state: 'failed',
      error: 'player_disabled',
    });
  });

  it('hands the row magnet to the player, with the identity of the episode', async () => {
    const harness = build();

    await harness.service.watch(1, 1, 3, '192.168.1.12:8481');
    await harness.preparer.whenIdle();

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
    await harness.preparer.whenIdle();

    const magnet = harness.record.prepared[0]?.magnet ?? '';
    expect(magnet.startsWith('magnet:?xt=urn:btih:hash123')).toBe(true);
    expect(magnet).toContain(`dn=${encodeURIComponent('[G] Show - 03 (1080p) [PT-BR]')}`);
    expect(magnet).toContain('tr=');
  });

  it('prepares a row that already exists, without a second queue item', async () => {
    const harness = build({
      episodes: [
        episode({
          download: {
            queueItemId: 'q-live',
            state: 'published',
            infoHash: 'hash123',
            phase: 'queued',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });

    const outcome = await watchOf(harness);
    await harness.preparer.whenIdle();

    expect(outcome.status).toBe(200);
    expect(outcome.body.queueItemId).toBe('q-live');
    expect(harness.record.grabbed).toEqual([]);
    expect(harness.record.prepared[0]).toMatchObject({
      hash: 'hash123',
      queueItemId: 'q-live',
      episodeId: '11',
    });
    // The row was never prepared, so the claim is honest: it goes back to preparing while it runs.
    expect(harness.record.phases[0]).toEqual({ id: 'q-live', state: 'preparing', error: null });
  });

  it('re-verifies a row the player already carries without dropping it out of downloading', async () => {
    const harness = build({
      episodes: [
        episode({
          download: {
            queueItemId: 'q-live',
            state: 'downloading',
            infoHash: 'hash123',
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });

    const outcome = await watchOf(harness);
    await harness.preparer.whenIdle();

    expect(outcome.body.state).toBe('downloading');
    // No `preparing` write: a second click cannot make the screen fall back from progress.
    expect(harness.record.phases.map((phase) => phase.state)).toEqual(['ready']);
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
    await harness.preparer.whenIdle();

    expect(harness.record.prepared[0]).toMatchObject({ hash: null, magnet: null });
    expect(outcome.status).toBe(202);
    expect(harness.record.phases.at(-1)).toEqual({
      id: 'q-new',
      state: 'failed',
      error: 'magnet_unavailable',
    });
  });
});
