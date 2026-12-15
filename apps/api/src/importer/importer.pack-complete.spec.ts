import 'reflect-metadata';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { EpisodeRepository, QueueRepository } from '../db/ports.js';
import type { QueueItem, Release, Series } from '../db/types.js';
import type { PlayerTorrent } from '../player/player.port.js';
import { pickVideoIndex } from '../player/thumb.js';
import { QueueEventService } from '../queue/queue.events.js';
import { ImporterCore } from './index.js';
import { ImportFiles } from './importer.files.js';
import { DownloadLocator } from './importer.location.js';
import { ImporterService } from './importer.service.js';
import { ImportSource } from './importer.source.js';

/**
 * Frente 2 (run anideck-pack-fluxo) — import de pack ja completo, evidencia viva 2026-12-14:
 * item 974f54de (pack 944 FMA 01~64, hash f708547e..., pedido [1]) foi
 * `published -> importing -> failed/no_video_files` 1s apos o grab e o hash entrou na
 * blocklist. O torrent compartilhado estava 100% sobre o subconjunto wanted anterior, mas o
 * arquivo do ep. 1 ainda nao tinha caido. Um sinal de conclusao prematuro nao pode virar
 * falha fatal nem blocklist: o pedido ainda nao esta no disco, entao o import defere e um
 * reprocesso (quando o arquivo cai) importa idempotente.
 *
 * A jornada usa FS temporario e as classes reais (locator, listagem, planner, copia) sobre
 * o shape de payload que watchdog/recovery enviam; so a persistencia (`episode_files`) e a
 * resolucao serie/release viram stub de captura.
 */

const HASH = 'f708547e4d4062f9ab35b325b6914d2208dcc0a9';
const PACK_NAME =
  '[Erai-raws] Fullmetal Alchemist - Brotherhood - 01 ~ 64 (V2) [1080p NF WEB-DL AVC AAC][MultiSub]';
// The transient reason the operator sees on the row while the requested files land.
const REQUESTED_MISSING = 'requested_files_missing';

const packFileName = (episode: number): string =>
  `[Erai-raws] Fullmetal Alchemist - Brotherhood - ${String(episode).padStart(2, '0')} [1080p NF WEB-DL AVC AAC][MultiSub][F${episode}ADE].mkv`;

interface Harness {
  readonly events: QueueEventService;
  readonly importer: ImporterService;
  readonly importSpy: ReturnType<typeof vi.spyOn>;
  readonly row: QueueItem;
  readonly transitions: Array<[string, string | null]>;
  readonly persist: ReturnType<typeof vi.fn>;
  readonly block: ReturnType<typeof vi.fn>;
  readonly publish: ReturnType<typeof vi.fn>;
  readonly downloadsRoot: string;
  readonly libraryRoot: string;
  readonly packDir: string;
}

const queueItem = (overrides: Partial<QueueItem> = {}): QueueItem =>
  ({
    id: '974f54de-5fa9-4b42-835e-6b5551398be9',
    seriesId: 7,
    releaseId: 944,
    season: 1,
    episodes: [1],
    magnet: `magnet:?xt=urn:btih:${HASH}`,
    torrentUrl: null,
    infoHash: HASH,
    state: 'published',
    attempts: 0,
    lastError: null,
    queuePriority: 0,
    jumpedAt: null,
    chainId: null,
    swapIndex: 0,
    swapReason: null,
    healthVerdict: null,
    healthCheckedAt: null,
    healthDetails: null,
    strikes: 0,
    createdAt: '2026-12-14T14:04:24.106Z',
    updatedAt: '2026-12-14T14:04:24.106Z',
    ...overrides,
  }) as QueueItem;

const build = async (
  options: { item?: QueueItem; packFiles?: number[] } = {},
): Promise<Harness> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pack-complete-'));
  const downloadsRoot = path.join(root, 'downloads');
  const libraryRoot = path.join(root, 'animes');
  const packDir = path.join(downloadsRoot, PACK_NAME);
  await mkdir(packDir, { recursive: true });
  await mkdir(libraryRoot, { recursive: true });
  for (const episode of options.packFiles ?? [2, 8, 9, 10]) {
    await writeFile(path.join(packDir, packFileName(episode)), `ep${episode}-bytes`);
  }

  const row = options.item ?? queueItem();
  const transitions: Array<[string, string | null]> = [];
  const queue = {
    findById: vi.fn(async (id: string) => (row.id === id ? row : null)),
    list: vi.fn(async () => [row]),
    transition: vi.fn(
      async (_id: string, state: QueueItem['state'], opts?: { lastError?: string | null }) => {
        // An explicit `lastError: null` clears the reason, like the real repository write.
        Object.assign(row, {
          state,
          lastError:
            opts !== undefined && 'lastError' in opts ? (opts.lastError ?? null) : row.lastError,
        });
        transitions.push([state, opts?.lastError ?? null]);
        return row;
      },
    ),
  } as unknown as QueueRepository;

  const series = { id: 7, titleRomaji: 'Hagane no Renkinjutsushi: FULLMETAL ALCHEMIST' } as Series;
  const release = {
    id: 944,
    seriesId: 7,
    title: PACK_NAME,
    infoHash: HASH,
    parsed: { isSeasonPack: true, isBatch: true, episodes: [1, 2, 8, 9, 10] },
  } as unknown as Release;
  const source = {
    load: vi.fn(async () => ({ series, release })),
  } as unknown as ImportSource;

  const config = {
    downloadsPath: downloadsRoot,
    libraryPath: libraryRoot,
    inPlace: false,
  } as AppConfig;
  const locator = new DownloadLocator(config);
  const files = new ImportFiles(
    { listBySeries: vi.fn(async () => []) } as unknown as EpisodeRepository,
    null,
  );
  const persist = vi.fn(
    async (_item: QueueItem, placed: readonly { targetPath: string; episodeNumber: number }[]) =>
      placed.map((file) => ({ path: file.targetPath, episodeNumber: file.episodeNumber })),
  );
  const publish = vi.fn(async () => undefined);
  const block = vi.fn(async () => undefined);
  const recorder = { persist, publish, block };

  const importer = new ImporterService(
    source,
    files,
    locator,
    recorder as never,
    new ImporterCore({ libraryPath: libraryRoot }),
  );
  const importSpy = vi.spyOn(importer, 'import');
  const events = new QueueEventService({ queue, importer, config });

  return {
    events,
    importer,
    importSpy,
    row,
    transitions,
    persist,
    block,
    publish,
    downloadsRoot,
    libraryRoot,
    packDir,
  };
};

const roots: string[] = [];
const tracked = async (options?: Parameters<typeof build>[0]): Promise<Harness> => {
  const harness = await build(options);
  roots.push(path.dirname(harness.downloadsRoot));
  return harness;
};

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const payload = (harness: Harness) => ({
  download_id: harness.row.id,
  hash: HASH,
  name: PACK_NAME,
  dir: harness.downloadsRoot,
});

const libraryFiles = async (harness: Harness): Promise<string[]> => {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else found.push(full);
    }
  };
  await walk(harness.libraryRoot);
  return found.sort();
};

describe('pack already complete — premature completion defers, landing imports (_PK2)', () => {
  it('defers while the requested episode file is absent, then imports it once it lands', async () => {
    const h = await tracked();

    // ANTES: published over a pack torrent at 100% of the previous wanted subset; the pack
    // folder holds eps 02/08/09/10, the requested ep. 1 has not landed, library is empty.
    expect(h.row).toMatchObject({ state: 'published', episodes: [1], lastError: null });
    expect(await libraryFiles(h)).toEqual([]);
    expect(h.importSpy).not.toHaveBeenCalled();
    expect(h.block).not.toHaveBeenCalled();

    // DURANTE: the premature completion signal (stale 100%) reaches the domain complete.
    const first = await h.events.complete(payload(h));
    await h.events.whenIdle();

    expect(first).toEqual({ ok: true, imported: false, reason: 'accepted' });
    // Positive: the row is alive again in downloading with the transient reason visible.
    expect(h.row).toMatchObject({ state: 'downloading', lastError: REQUESTED_MISSING });
    expect(h.transitions).toEqual([
      ['importing', null],
      ['downloading', REQUESTED_MISSING],
    ]);
    // Negative: no fatal failure, no blocklist, nothing copied, nothing persisted.
    expect(h.row.state).not.toBe('failed');
    expect(h.row.state).not.toBe('imported');
    expect(h.block).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
    expect(await libraryFiles(h)).toEqual([]);

    // DURANTE: the requested file lands in the pack folder (the download finishes).
    await writeFile(path.join(h.packDir, packFileName(1)), 'ep1-bytes');

    const second = await h.events.complete(payload(h));
    await h.events.whenIdle();

    // DEPOIS: imported once; only the requested episode reaches the library, byte for byte.
    expect(second).toEqual({ ok: true, imported: false, reason: 'accepted' });
    expect(h.row).toMatchObject({ state: 'imported', lastError: null });
    expect(h.transitions).toEqual([
      ['importing', null],
      ['downloading', REQUESTED_MISSING],
      ['importing', null],
      ['imported', null],
    ]);
    expect(h.persist).toHaveBeenCalledTimes(1);
    expect(h.persist.mock.calls[0]?.[1]).toMatchObject([{ episodeNumber: 1 }]);
    expect(h.publish).toHaveBeenCalledTimes(1);
    expect(h.block).not.toHaveBeenCalled();

    const placed = await libraryFiles(h);
    expect(placed).toHaveLength(1);
    expect(placed[0]).toContain('S01E01');
    expect(await readFile(placed[0] as string, 'utf8')).toBe('ep1-bytes');
    // Negative: sibling episodes of the pack were never copied into the library.
    expect(placed.join('\n')).not.toContain('S01E02');
    expect(placed.join('\n')).not.toContain('S01E09');

    // Idempotent reprocessing: a third signal imports nothing again.
    const third = await h.events.complete(payload(h));
    await h.events.whenIdle();
    expect(third).toEqual({ ok: true, imported: true, reason: 'already_imported' });
    expect(h.importSpy).toHaveBeenCalledTimes(2);
    expect(h.persist).toHaveBeenCalledTimes(1);
    expect(await libraryFiles(h)).toHaveLength(1);
  });

  it('still fails fatally (and blocks) when no episode was requested and the payload has no videos', async () => {
    const h = await tracked({ item: queueItem({ episodes: [] }), packFiles: [] });

    const outcome = await h.events.complete(payload(h));
    await h.events.whenIdle();

    expect(outcome).toEqual({ ok: true, imported: false, reason: 'accepted' });
    expect(h.row).toMatchObject({ state: 'failed', lastError: 'no_video_files' });
    expect(h.block).toHaveBeenCalledTimes(1);
    expect(h.block).toHaveBeenCalledWith(expect.anything(), 'no_video_files');
    expect(h.persist).not.toHaveBeenCalled();
  });

  it('playback leg: after the deferred import, episode 1 resolves to its own pack file', async () => {
    const h = await tracked();
    // The torrent as the player sees it: pack files in torrent order, ep. 10 the largest.
    const torrent = (episodes: readonly number[]): PlayerTorrent => ({
      hash: HASH,
      name: PACK_NAME,
      percentDone: 1,
      files: episodes.map((episode, index) => ({
        index,
        name: `${PACK_NAME}/${packFileName(episode)}`,
        length: episode === 10 ? 9000 : 1000 + episode,
        bytesCompleted: episode === 10 ? 9000 : 1000 + episode,
      })),
    });
    const LARGEST = 4;

    // ANTES: nothing imported yet and the requested file is not in the torrent listing.
    expect(h.persist).not.toHaveBeenCalled();
    expect(pickVideoIndex(torrent([2, 8, 9, 10]), null, { episode: 1, season: 1 })).toBeNull();

    // DURANTE: the premature signal defers the row; the download lands the ep. 1 file.
    await h.events.complete(payload(h));
    await h.events.whenIdle();
    expect(h.row).toMatchObject({ state: 'downloading', lastError: REQUESTED_MISSING });
    await writeFile(path.join(h.packDir, packFileName(1)), 'ep1-bytes');
    const live = torrent([1, 2, 8, 9, 10]);
    // Positive: the asked episode resolves by name to its own index. Negative: never the largest.
    expect(pickVideoIndex(live, null, { episode: 1, season: 1 })).toBe(0);
    expect(pickVideoIndex(live, null, { episode: 1, season: 1 })).not.toBe(LARGEST);

    // DEPOIS: the reprocessing imports; playback resolves through the imported source path.
    await h.events.complete(payload(h));
    await h.events.whenIdle();
    expect(h.row).toMatchObject({ state: 'imported' });
    const placed = h.persist.mock.calls[0]?.[1] as Array<{ sourcePath: string }> | undefined;
    expect(placed).toHaveLength(1);
    expect(pickVideoIndex(live, placed?.[0]?.sourcePath ?? null, { episode: 1, season: 1 })).toBe(
      0,
    );
    // Negative: an episode the pack listing does not name refuses instead of guessing...
    expect(pickVideoIndex(live, null, { episode: 7, season: 1 })).toBeNull();
    // ...and a sibling episode still resolves to its own file, never to episode 1's.
    expect(pickVideoIndex(live, null, { episode: 9, season: 1 })).toBe(3);
  });

  it('keeps an empty payload directory fatal: no videos at all is still no_video_files', async () => {
    // Boundary of the deferral above: it fires only when the payload holds videos but none
    // of the requested episodes. A directory with no video files at all is a torrent with
    // nothing to import — the pre-existing fatal/blocklist contract (`events.spec.ts`).
    const h = await tracked({ packFiles: [] });

    await h.events.complete(payload(h));
    await h.events.whenIdle();

    expect(h.row).toMatchObject({ state: 'failed', lastError: 'no_video_files' });
    expect(h.block).toHaveBeenCalledTimes(1);
    expect(h.block).toHaveBeenCalledWith(expect.anything(), 'no_video_files');
    expect(h.persist).not.toHaveBeenCalled();
  });
});
