import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Failure paths of `copy.ts` need a filesystem that lies. This file mocks only `node:fs/promises`
 * and wraps the real implementation: poking at a source path is enough to make a `.part` copy the
 * wrong bytes, and an `EIO` from `copyFile`/`link` exercises the unexpected-error branch.
 */
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const actualCopyFile = actual.copyFile;
  const actualLink = actual.link;

  const copyFile = (async (
    source: Parameters<typeof actualCopyFile>[0],
    destination: Parameters<typeof actualCopyFile>[1],
    mode?: Parameters<typeof actualCopyFile>[2],
  ) => {
    const marker = String(source);
    if (marker.includes('io-error-')) {
      throw Object.assign(new Error('simulated EIO'), { code: 'EIO' });
    }
    await actualCopyFile(source, destination, mode);
    if (marker.includes('corrupt-')) {
      const sourceStat = await actual.stat(source);
      await actual.writeFile(destination, 'z'.repeat(sourceStat.size));
    } else if (marker.includes('short-')) {
      await actual.writeFile(destination, '');
    }
  }) as unknown as typeof actual.copyFile;

  const link = (async (
    existingPath: Parameters<typeof actualLink>[0],
    newPath: Parameters<typeof actualLink>[1],
  ) => {
    if (String(existingPath).includes('link-error-')) {
      throw Object.assign(new Error('simulated EIO'), { code: 'EIO' });
    }
    return actualLink(existingPath, newPath);
  }) as unknown as typeof actual.link;

  return { ...actual, copyFile, link };
});

const { placeFile } = await import('../../src/importer/copy.js');
const { planImport } = await import('../../src/importer/map.js');

const temporaryDirectories: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'anime-importer-verify-'));
  temporaryDirectories.push(root);
  return root;
}

async function planForMarker(marker: string, libraryRoot: string) {
  const directory = path.join(libraryRoot, '..', `${marker}downloads`);
  await mkdir(directory, { recursive: true });
  const sourcePath = path.join(directory, '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv');
  await writeFile(sourcePath, 'payload that should survive verification');
  const sourceStat = await stat(sourcePath);
  return planImport({
    files: [{ path: sourcePath, size: sourceStat.size }],
    seriesTitleRomaji: 'Yagate Kimi ni Naru',
    season: 1,
    isSeasonPack: false,
    libraryRoot,
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('placeFile — verification and unexpected errors', () => {
  it('reports a checksum mismatch and removes the .part file', async () => {
    const root = await makeTempRoot();
    const plan = await planForMarker('corrupt-', path.join(root, 'library'));

    const result = await placeFile(plan, { mode: 'copy' });

    expect(result.placed).toEqual([]);
    expect(result.conflicts).toEqual([
      { path: plan.episodes[0]!.targetPath, reason: 'checksum_mismatch' },
    ]);
  });

  it('reports a size mismatch before hashing', async () => {
    const root = await makeTempRoot();
    const plan = await planForMarker('short-', path.join(root, 'library'));

    const result = await placeFile(plan, { mode: 'copy' });

    expect(result.conflicts).toEqual([
      { path: plan.episodes[0]!.targetPath, reason: 'size_mismatch' },
    ]);
  });

  it('propagates an unexpected copy error so the queue can fail the item', async () => {
    const root = await makeTempRoot();
    const plan = await planForMarker('io-error-', path.join(root, 'library'));

    await expect(placeFile(plan, { mode: 'copy' })).rejects.toThrow('simulated EIO');
  });

  it('propagates an unexpected hardlink error so the queue can fail the item', async () => {
    const root = await makeTempRoot();
    const plan = await planForMarker('link-error-', path.join(root, 'library'));

    await expect(placeFile(plan, { mode: 'hardlink' })).rejects.toThrow('simulated EIO');
  });
});
