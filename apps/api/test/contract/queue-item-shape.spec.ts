import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseContext } from '../../src/db/index.js';
import type { QueueState } from '../../src/db/types.js';
import type { QueueItemDto } from '../../src/queue/dto/queue-item.dto.js';
import type { QueueTestApp } from '../queue/helpers.js';
import { createQueueTestApp } from '../queue/helpers.js';

/**
 * The producer half of the queue item contract (`contracts/http/queue-item.v1.json`).
 *
 * Both sides used to author their own idea of the body: this api's queue spec declared a dozen
 * fields by hand and the web tests wrote their own bodies, so a field added here could reach the
 * browser unnoticed. This spec builds one row through the real path — repository writes, the real
 * `GET /api/v1/queue` route, `toQueueItemDto` — and pins the body it answers.
 *
 * `UPDATE_CONTRACT_FIXTURES=1` rewrites the committed file; otherwise the file must deep-equal what
 * the producer just emitted, which is what makes the fixture bite in both directions: a field the
 * mapper gains (or loses) updates the body and the web's declared key set stops matching.
 *
 * Nothing here is random: the row id is handed to `create`, and every clock-derived field
 * (`createdAt`, `updatedAt`, the timeline stamps) is replaced by a frozen constant before the body
 * is compared, so two runs write byte-identical files on any day.
 */

const FIXTURE_PATH = fileURLToPath(
  new URL('../../../../contracts/http/queue-item.v1.json', import.meta.url),
);

/** Frozen identity: the row's uuid is the download id every hub event carries. */
const ITEM_ID = '6f1c0d3e-2b4a-4a6f-9c1e-0d9b8a7c6b5a';
const SERIES_TITLE = 'Yagate Kimi ni Naru';
const SERIES_ROOT = `/library/${SERIES_TITLE}`;
const INFO_HASH = '0123456789abcdef0123456789abcdef01234567';

const CREATED_AT = '2026-01-01T00:00:00.000Z';
const UPDATED_AT = '2026-01-01T00:04:30.000Z';
const SWAPPED_AT = '2026-01-01T00:00:30.000Z';
const TRANSLATED_AT = '2026-01-01T00:05:00.000Z';
const REMOVED_AT = '2026-01-02T00:00:00.000Z';

/** The timeline is frozen per state, so the fixture does not depend on which entry came first. */
const TIMELINE_AT: Readonly<Record<QueueState, string>> = {
  queued: '2026-01-01T00:00:00.000Z',
  published: '2026-01-01T00:01:00.000Z',
  downloading: '2026-01-01T00:02:00.000Z',
  importing: '2026-01-01T00:03:00.000Z',
  imported: '2026-01-01T00:04:00.000Z',
  failed: '2026-01-01T00:06:00.000Z',
  cancelled: '2026-01-01T00:07:00.000Z',
  swapped: '2026-01-01T00:08:00.000Z',
};

/** The states a settled pack walks through, one legal edge at a time. */
const PATH_TO_IMPORTED = ['published', 'downloading', 'importing', 'imported'] as const;

const openApps: QueueTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

/**
 * One series, one release and one imported queue row with everything the DTO can carry: two
 * imported files (one of them deleted afterwards), a translation delivery, a removed episode, a
 * deleted payload and a swap the watchdog recorded for the chain.
 */
const seedPinnedItem = async (db: DatabaseContext): Promise<void> => {
  const series = await db.series.create({
    anilistId: 101_573,
    titleRomaji: SERIES_TITLE,
    format: 'TV',
    rootFolder: SERIES_ROOT,
    episodesTotal: 13,
    monitored: true,
  });

  const [release] = await db.releases.insertMany([
    {
      seriesId: series.id,
      indexer: 'nyaa',
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv',
      guid: 'https://nyaa.si/view/1998395',
      infoHash: INFO_HASH,
      size: 1_234_567_890,
      seeders: 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season: 1, episodes: [1], subs: 'eng' },
      score: 55,
      verdict: 'accepted',
      reasons: ['resolution_1080p'],
    },
  ]);
  if (release === undefined) throw new Error('release insert returned no row');

  await db.queue.create({
    id: ITEM_ID,
    seriesId: series.id,
    releaseId: release.id,
    season: 1,
    episodes: [1, 2],
    magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
    infoHash: INFO_HASH,
  });

  let item = await db.queue.findById(ITEM_ID);
  for (const next of PATH_TO_IMPORTED) {
    const updated = await db.queue.transition(ITEM_ID, next);
    if (updated === null) throw new Error(`queue item ${ITEM_ID} vanished on the way to ${next}`);
    item = updated;
  }
  if (item === null) throw new Error('seeded queue item cannot be read back');

  const episodes = await db.episodes.createMany(series.id, [
    { season: 1, number: 1 },
    { season: 1, number: 2 },
  ]);

  for (const episode of episodes) {
    await db.episodes.saveFile({
      episodeId: episode.id,
      path: `${SERIES_ROOT}/Season 01/[SubsPlease] Yagate Kimi ni Naru - 0${episode.number} (1080p).mkv`,
      size: 350_000_000 + episode.number,
      quality: '1080p',
      releaseGroup: 'SubsPlease',
      method: 'copy',
    });
  }

  await db.queue.recordTranslation({
    downloadId: ITEM_ID,
    status: 'ok',
    reason: null,
    file: `${SERIES_ROOT}/Season 01/[SubsPlease] Yagate Kimi ni Naru - 02 (1080p).mkv`,
    at: TRANSLATED_AT,
  });
  await db.queue.markDownloadRemoved(ITEM_ID, REMOVED_AT);

  // Episode 1's library file was deleted after the import: the row keeps the stamp, `files` keeps
  // only the file that is still there.
  const first = episodes.find((episode) => episode.number === 1);
  if (first === undefined) throw new Error('episode 1 was not materialised');
  await db.episodes.removeFile(first.id);
  await db.queue.markEpisodeRemoved(ITEM_ID, 1);

  await db.queue.recordSwap({
    downloadId: ITEM_ID,
    nextDownloadId: null,
    seriesId: series.id,
    season: 1,
    episodes: [1, 2],
    fromInfoHash: INFO_HASH,
    fromTitle: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv',
    fromIndexer: 'nyaa',
    toInfoHash: null,
    toTitle: null,
    toIndexer: null,
    reason: 'no_peers',
    details: { verdict: 'no_peers', peersConnected: 0, ageSeconds: 5400 },
    createdAt: SWAPPED_AT,
  });
};

/**
 * The one page width the repo formats to; the generator below honours it so the file it writes is
 * also the file `pnpm format:check` expects.
 */
const PRINT_WIDTH = 100;

/**
 * JSON in prettier's style. `JSON.stringify(value, null, 2)` differs in exactly one way from the
 * committed file: prettier keeps a short array of scalars on its own line (`"episodes": [1, 2]`),
 * and a regenerated fixture would otherwise have to be reformatted before it could be committed.
 */
const printJson = (value: unknown, indent: number, column: number): string => {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    const inline = `[${value.map((item) => printJson(item, 0, 0)).join(', ')}]`;
    if (!inline.includes('\n') && column + inline.length + 1 <= PRINT_WIDTH) return inline;
    const items = value.map((item) => `${pad}  ${printJson(item, indent + 2, indent + 2)}`);
    return `[\n${items.join(',\n')}\n${pad}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([key, item]) => {
      const head = `${pad}  ${JSON.stringify(key)}: `;
      return `${head}${printJson(item, indent + 2, head.length)}`;
    });
    return `{\n${lines.join(',\n')}\n${pad}}`;
  }
  return JSON.stringify(value);
};

const toFixtureJson = (value: unknown): string => `${printJson(value, 0, 0)}\n`;

/** Replaces the two clock-derived groups so the body is the same on every run. */
const freeze = (dto: QueueItemDto): QueueItemDto => ({
  ...dto,
  id: ITEM_ID,
  chainId: ITEM_ID,
  createdAt: CREATED_AT,
  updatedAt: UPDATED_AT,
  timeline: dto.timeline.map((entry) => ({ state: entry.state, at: TIMELINE_AT[entry.state] })),
});

/** The body exactly as the api answers `GET /api/v1/queue`, with the frozen fields restored. */
const produceQueueItem = async (app: QueueTestApp): Promise<QueueItemDto> => {
  const response = await request(app.app.getHttpServer()).get('/api/v1/queue').expect(200);
  const body = response.body as QueueItemDto[];
  expect(body).toHaveLength(1);
  const [first] = body;
  if (first === undefined) throw new Error('the queue list answered no row');
  return freeze(first);
};

describe('QueueItemDTO contract fixture', () => {
  it('commits exactly the body the api produces', async () => {
    const app = await createQueueTestApp();
    openApps.push(app);
    await seedPinnedItem(app.db);

    const produced = await produceQueueItem(app);

    if (process.env.UPDATE_CONTRACT_FIXTURES === '1') {
      mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
      writeFileSync(FIXTURE_PATH, toFixtureJson(produced));
    }

    const committed: unknown = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
    expect(committed).toEqual(produced);
  });

  it('pins the invariants the web relies on, so the fixture cannot drift silently', async () => {
    const app = await createQueueTestApp();
    openApps.push(app);
    await seedPinnedItem(app.db);

    const produced = await produceQueueItem(app);

    // The detail-only field never leaks into the list body.
    expect(produced.transitions).toBeUndefined();
    // The magnet/torrent_url/info_hash columns are internal; the source carries the infohash.
    expect(Object.keys(produced)).not.toContain('magnet');
    expect(produced.source?.infoHash).toBe(INFO_HASH);
    expect(produced.phase).toBe('imported');
    expect(produced.removedEpisodes).toEqual([1]);
    expect(produced.files.map((file) => file.episode)).toEqual([2]);
    expect(produced.translation).toEqual({ status: 'ok', at: TRANSLATED_AT, reason: null });
    expect(produced.swap).toEqual({ count: 1, reason: 'no_peers', at: SWAPPED_AT });
  });
});
