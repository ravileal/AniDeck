import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseContext } from '../../src/db/index.js';
import type { EpisodeFile, QueueItem, Series } from '../../src/db/types.js';
import type { FileRemovedPayload } from '../../src/series/series.events.js';
import type { TransmissionPort } from '../../src/queue/transmission.port.js';
import { INFO_HASH } from '../queue/grab/helpers.js';
import type { QueueTestApp } from '../queue/helpers.js';
import { createQueueTestApp, seedQueueItem } from '../queue/helpers.js';
import { validate } from './schema.js';
import { readJson } from './source.js';

/**
 * The `file.removed` the **cancel** path publishes, pinned to the v1 contract (T65).
 *
 * Cancelling a queue row takes back the library files that row imported and owes the hub one
 * `file.removed` per file. That event leaves this repo: the hub stores it raw and the media-stack
 * `transmission-remove` command reads `info_hash`, `torrent_path` and `torrent_action` off it. A
 * cancel that omits `download_id` or guesses the verdict therefore leaves the torrent running in
 * the client with no error anywhere — no 5xx, no log line, nothing to grep.
 *
 * `publish.spec.ts` validates the *episode delete* literal of the same topic; both flows share
 * `series/series.removal.publish.ts`, but they build the torrent differently (the delete resolves
 * it from the download list, the cancel passes its own row), so the shared builder alone does not
 * make the cancel's literal correct. This spec drives `POST /api/v1/queue/:id/cancel` and asserts
 * the ten required fields **by name**, the verdict from `series/series.torrent.ts`'s real rule in
 * both directions, the provenance of `download_id`/`info_hash`/`torrent_path`, and silence on a
 * repeat — by counting events, because "it did not throw" is exactly the shape of a publisher that
 * says nothing at all.
 */

const SCHEMA = readJson<Record<string, unknown>>(
  'contracts/hub/topics/file.removed.v1.schema.json',
);

/** The contract's ten required names, spelled out so a rename fails by name in this spec too. */
const REQUIRED_FIELDS = [
  'event',
  'title',
  'series_id',
  'season',
  'episodes',
  'path',
  'torrent_path',
  'info_hash',
  'download_id',
  'torrent_action',
] as const;

/** The pack row's own hash: deliberately not the release's, so `info_hash` cannot be a fallback. */
const ROW_HASH = 'fedcba9876543210fedcba9876543210fedcba98';

const openApps: QueueTestApp[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A client that answers every call with nothing; the assertions are about the hub event. */
const transmission: TransmissionPort = {
  listFiles: async () => [],
  selectFiles: async () => undefined,
  removeTorrent: async () => undefined,
  stopTorrent: async () => undefined,
  startTorrent: async () => undefined,
  moveToTop: async () => true,
};

interface CancelApp {
  app: QueueTestApp;
  library: string;
}

const boot = async (): Promise<CancelApp> => {
  const library = await mkdtemp(path.join(os.tmpdir(), 'anime-cancel-contract-'));
  tempDirs.push(library);
  const app = await createQueueTestApp({ env: { LIBRARY_PATH: library }, transmission });
  openApps.push(app);
  return { app, library };
};

/** A row on `series` that names `episodes` in season 1, walked to `published` (cancelable). */
const seedPackRow = async (
  db: DatabaseContext,
  series: Series,
  releaseId: number,
  episodes: readonly number[],
): Promise<QueueItem> => {
  const created = await db.queue.create({
    seriesId: series.id,
    releaseId,
    season: 1,
    episodes: [...episodes],
    magnet: `magnet:?xt=urn:btih:${ROW_HASH}`,
    torrentUrl: null,
    infoHash: ROW_HASH,
  });
  const published = await db.queue.transition(created.id, 'published', { lastError: null });
  if (published === null) throw new Error(`queue item ${created.id} disappeared while seeding`);
  return published;
};

interface PlacedFile {
  episodeId: number;
  target: string;
  file: EpisodeFile;
}

/** Writes a real library file for episode `number`, attributed to `queueItemId`. */
const placeFile = async (
  db: DatabaseContext,
  library: string,
  series: Series,
  number: number,
  queueItemId: string,
): Promise<PlacedFile> => {
  const [episode] = await db.episodes.createMany(series.id, [{ season: 1, number }]);
  if (episode === undefined) throw new Error('episode was not created');
  const folder = path.join(library, series.titleRomaji);
  await mkdir(folder, { recursive: true });
  const target = path.join(folder, `episode ${number}.mkv`);
  await writeFile(target, `bytes of episode ${number}`);
  const file = await db.episodes.saveFile({
    episodeId: episode.id,
    path: target,
    sourcePath: `pack/episode ${number}.mkv`,
    method: 'copy',
    size: 42,
    queueItemId,
  });
  await db.episodes.setHasFile(episode.id, true);
  return { episodeId: episode.id, target, file };
};

/** Every `file.removed` the app published, in publish order. */
const removedEvents = (app: QueueTestApp): FileRemovedPayload[] =>
  app.publisher.calls
    .filter((call) => call.topic === 'file.removed')
    .map((call) => call.payload as unknown as FileRemovedPayload);

/** The single `file.removed` of a run, or a named failure — never an index into an empty list. */
const onlyRemoved = (app: QueueTestApp): FileRemovedPayload => {
  const events = removedEvents(app);
  if (events.length !== 1) throw new Error(`expected one file.removed, captured ${events.length}`);
  return events[0]!;
};

const cancel = (app: QueueTestApp, id: string): request.Test =>
  request(app.app.getHttpServer()).post(`/api/v1/queue/${id}/cancel`);

/** A copy of `payload` without `field` — the omission this contract exists to catch. */
const drop = (payload: FileRemovedPayload, field: string): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...payload };
  delete copy[field];
  return copy;
};

describe('POST /api/v1/queue/:id/cancel — the file.removed it owes the hub', () => {
  it('publishes exactly one event and it honours contracts/hub/topics/file.removed.v1', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const row = await seedPackRow(app.db, series, release.id, [1]);
    const placed = await placeFile(app.db, library, series, 1, row.id);

    await cancel(app, row.id).expect(202);

    const payload = onlyRemoved(app);
    expect(
      validate(SCHEMA, payload),
      'the cancel published a file.removed the hub contract refuses',
    ).toEqual([]);
    // Six of the ten by name here; `torrent_path`, `info_hash`, `download_id` and `torrent_action`
    // have their own cases below, and the next test proves all ten are present.
    expect(payload['event']).toBe('EpisodeFileDelete');
    expect(payload['title']).toBe(series.titleRomaji);
    expect(payload['series_id']).toBe(series.id);
    expect(payload['season']).toBe(1);
    expect(payload['episodes']).toEqual([1]);
    expect(payload['path']).toBe(placed.target);
  });

  it('sends all ten required fields — the schema’s own list is the checklist', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const row = await seedPackRow(app.db, series, release.id, [1]);
    await placeFile(app.db, library, series, 1, row.id);

    await cancel(app, row.id).expect(202);

    const payload = onlyRemoved(app);
    const required = SCHEMA['required'] as string[];
    expect(new Set(required)).toEqual(new Set(REQUIRED_FIELDS));
    for (const field of REQUIRED_FIELDS) {
      expect(Object.keys(payload), `${field} is not in the published payload`).toContain(field);
    }
  });

  it('is the payload the validator would reject if download_id went missing', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const row = await seedPackRow(app.db, series, release.id, [1]);
    await placeFile(app.db, library, series, 1, row.id);

    await cancel(app, row.id).expect(202);

    // Negative control: the assertion above is only worth having if this exact literal, minus the
    // field the media-stack command needs to find its torrent, fails naming that field.
    const issues = validate(SCHEMA, drop(onlyRemoved(app), 'download_id'));
    expect(issues.map((issue) => issue.path)).toContain('$.download_id');
    expect(issues.find((issue) => issue.path === '$.download_id')?.message).toBe(
      'required field is missing',
    );
  });
});

describe('the pack verdict of a cancelled row — series/series.torrent.ts, not a guess', () => {
  it('says keep while another episode the cancelled row names still has a file', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const pack = await seedPackRow(app.db, series, release.id, [1, 2]);
    await placeFile(app.db, library, series, 1, pack.id);
    // Episode 2 exists with a file of its own, imported by a different row: the torrent still
    // backs something in the library, so dropping it would orphan that file.
    const other = await seedPackRow(app.db, series, release.id, [2]);
    const sibling = await placeFile(app.db, library, series, 2, other.id);

    await cancel(app, pack.id).expect(202);

    const payload = onlyRemoved(app);
    expect(payload['episodes']).toEqual([1]);
    expect(payload['torrent_action']).toBe('keep');
    // The verdict is per file, not per request: the sibling's row is untouched.
    await expect(app.db.episodes.findById(sibling.episodeId)).resolves.toMatchObject({
      file: { queueItemId: other.id },
    });
  });

  it('says remove when the file that just left was the last one the row imported', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const pack = await seedPackRow(app.db, series, release.id, [1, 2]);
    await placeFile(app.db, library, series, 1, pack.id);
    // Episode 2 is named by the row but has no file: this was the pack's only trace in the library.
    await app.db.episodes.createMany(series.id, [{ season: 1, number: 2 }]);

    await cancel(app, pack.id).expect(202);

    const payload = onlyRemoved(app);
    expect(payload['torrent_action']).toBe('remove');
    // A cancel never asks the executor to delete torrent data: the pack stays as cache.
    expect(payload['torrent_delete_data']).toBe(false);
    // ...and the sibling the row names is still there, without a file: the verdict was read from
    // `has file`, not from the roster alone.
    const sibling = (await app.db.episodes.listBySeries(series.id)).find((row) => row.number === 2);
    expect(sibling?.file).toBeNull();

    // The verdict is an enum on the wire: any other word is drift the executor cannot act on.
    expect(validate(SCHEMA, payload)).toEqual([]);
    const wrongVerdict = validate(SCHEMA, { ...payload, torrent_action: 'delete' });
    expect(wrongVerdict).toHaveLength(1);
    expect(wrongVerdict[0]?.path.startsWith('$.torrent_action')).toBe(true);
    expect(wrongVerdict[0]?.message).toContain('expected one of "keep", "remove"');
  });
});

describe('the provenance of the cancel’s file.removed', () => {
  it('names the cancelled row as download_id, and the file row’s own torrent_path', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const pack = await seedPackRow(app.db, series, release.id, [1, 2]);
    const placed = await placeFile(app.db, library, series, 1, pack.id);
    // A second row of the same series: `download_id` must be the cancelled one, never "a row that
    // covers this episode" — the two are different rows on purpose here.
    const covering = await seedPackRow(app.db, series, release.id, [1]);

    await cancel(app, pack.id).expect(202);

    const payload = onlyRemoved(app);
    expect(payload['download_id']).toBe(pack.id);
    expect(payload['download_id']).not.toBe(covering.id);
    expect(payload['download_id']).not.toBe(String(series.id));
    // The row's hash, not the release's (INFO_HASH) and not the covering row's: the payload
    // describes the torrent that was cancelled.
    expect(payload['info_hash']).toBe(ROW_HASH);
    expect(payload['info_hash']).not.toBe(INFO_HASH);
    expect(payload['torrent_path']).toBe(placed.file.sourcePath);
    expect(payload['path']).toBe(placed.target);
  });
});

describe('a cancel with nothing left to remove stays silent', () => {
  it('publishes nothing on a second cancel, and the count stays at one', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const row = await seedPackRow(app.db, series, release.id, [1]);
    await placeFile(app.db, library, series, 1, row.id);

    await cancel(app, row.id).expect(202);
    expect(removedEvents(app)).toHaveLength(1);

    // The row is `cancelled` now: the route refuses, and the refusal must not carry a second event.
    await cancel(app, row.id).expect(409);
    expect(removedEvents(app), 'a refused cancel republished file.removed').toHaveLength(1);
  });

  it('publishes nothing when the attributed file row is already gone', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const row = await seedPackRow(app.db, series, release.id, [1]);
    const placed = await placeFile(app.db, library, series, 1, row.id);
    // The file was removed elsewhere (an episode delete, a manual unlink): attribution is gone,
    // so the cancel has nothing to take back and nothing to announce.
    await expect(app.db.episodes.removeFile(placed.episodeId)).resolves.toBe(true);

    await cancel(app, row.id).expect(202);

    expect(removedEvents(app), 'a cancel with no file left announced a removal').toHaveLength(0);
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'cancelled',
      removedEpisodes: [],
    });
  });
});
