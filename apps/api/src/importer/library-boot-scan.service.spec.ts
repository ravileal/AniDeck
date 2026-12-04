import 'reflect-metadata';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import { LibraryBootScanService } from './library-boot-scan.service.js';
import { LibraryScanError, LibraryScanService } from './library-scan.service.js';
import type { LibraryScanResult } from './library-scan.service.js';

/**
 * T91 — the boot trigger.
 *
 * The properties that make a scan-on-boot safe to ship, measured with no container: the hook starts
 * exactly one run and returns before it finishes (the boot must not wait), the switch disables it,
 * a failed run never rejects, and a *second boot* over the same folder registers nothing new —
 * which is the restart-safety requirement of the rest of the stack.
 */

const EPISODE_BYTES = 30 * 1024 * 1024;

const makeVideo = async (file: string): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '');
  await truncate(file, EPISODE_BYTES);
};

const configOf = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({
    libraryPath: '/library',
    libraryScanOnBoot: true,
    ...overrides,
  }) as unknown as AppConfig;

const EMPTY_RESULT: LibraryScanResult = {
  scanned: 0,
  registered: 0,
  skipped: 0,
  ambiguous: [],
  adopted: [],
  dryRun: false,
};

/** A scan that answers a promise the test resolves by hand, so "still running" is observable. */
const heldScan = () => {
  let release = (): void => undefined;
  const calls: unknown[] = [];
  const finished = new Promise<void>((resolve) => {
    release = resolve;
  });
  const scan = {
    scan: async (request: unknown): Promise<LibraryScanResult> => {
      calls.push(request);
      await finished;
      return EMPTY_RESULT;
    },
  };
  return { scan, calls, release };
};

describe('LibraryBootScanService — the trigger', () => {
  it('starts the scan from the boot hook and returns before it finishes', async () => {
    const { scan, calls, release } = heldScan();
    const service = new LibraryBootScanService(configOf(), scan as unknown as LibraryScanService);

    service.onApplicationBootstrap();

    // The hook returned while the run is still awaiting: that is what keeps the port free for
    // `/health` while the tree is walked.
    expect(calls).toEqual([{ adopt: true }]);
    release();
    await expect(service.start()).resolves.toEqual(EMPTY_RESULT);
  });

  it('runs once however many callers ask, answering the run in flight', async () => {
    const { scan, calls, release } = heldScan();
    const service = new LibraryBootScanService(configOf(), scan as unknown as LibraryScanService);

    const first = service.start();
    const second = service.start();
    service.onApplicationBootstrap();

    expect(calls).toHaveLength(1);
    release();
    expect(await second).toBe(await first);
  });

  it('does nothing when LIBRARY_SCAN_ON_BOOT=0', async () => {
    const { scan, calls } = heldScan();
    const service = new LibraryBootScanService(
      configOf({ libraryScanOnBoot: false }),
      scan as unknown as LibraryScanService,
    );

    await expect(service.start()).resolves.toBeNull();
    expect(calls).toEqual([]);
  });

  it('never rejects the boot: a missing library path is a warning', async () => {
    const scan = {
      scan: async (): Promise<LibraryScanResult> => {
        throw new LibraryScanError('library_path_missing');
      },
    };
    const service = new LibraryBootScanService(configOf(), scan as unknown as LibraryScanService);

    service.onApplicationBootstrap();

    await expect(service.start()).resolves.toBeNull();
  });
});

describe('LibraryBootScanService — a second boot', () => {
  let context: DatabaseContext;
  let root: string;
  let scan: LibraryScanService;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'anime-boot-scan-'));
    context = await openDatabase({ path: ':memory:', migrate: true });
    scan = new LibraryScanService(
      configOf({ libraryPath: root }),
      context.series,
      context.episodes,
    );
  });

  afterEach(async () => {
    await context.close();
    await rm(root, { recursive: true, force: true });
  });

  it('adopts the folder and its files on the first boot and registers nothing new on the second', async () => {
    await makeVideo(path.join(root, 'Flying Witch', 'Flying Witch - 01 [1080p].mkv'));
    await makeVideo(path.join(root, 'Flying Witch', 'Flying Witch - 02 [1080p].mkv'));
    const boot = (): LibraryBootScanService =>
      new LibraryBootScanService(configOf({ libraryPath: root }), scan);

    const first = await boot().start();
    expect(first).toMatchObject({ scanned: 2, registered: 2, skipped: 0 });
    expect(first?.adopted).toHaveLength(1);

    // The restart: same folder, same database, a fresh trigger — exactly what a `docker restart`
    // does. Nothing is created twice.
    const second = await boot().start();
    expect(second).toMatchObject({ scanned: 2, registered: 0, skipped: 2 });
    expect(second?.adopted).toEqual([]);

    const series = await context.series.list();
    expect(series).toHaveLength(1);
    expect(series[0]?.titleRomaji).toBe('Flying Witch');

    const episodes = await context.episodes.listBySeries(series[0]?.id ?? 0);
    expect(episodes.map((episode) => episode.number).sort()).toEqual([1, 2]);
    for (const episode of episodes) {
      expect(episode.hasFile).toBe(true);
      expect(episode.file?.method).toBe('none');
    }
  });
});
