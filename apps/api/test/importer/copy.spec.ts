import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { placeFile, sha256File } from '../../src/importer/copy.js';
import type { ImportPlan } from '../../src/importer/map.js';
import { planImport } from '../../src/importer/map.js';

const temporaryDirectories: string[] = [];

async function makeTempRoot(prefix = 'anime-importer-'): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(root);
  return root;
}

async function makeCrossDeviceRoot(): Promise<string | null> {
  try {
    const root = await mkdtemp(path.join('/dev/shm', 'anime-importer-'));
    temporaryDirectories.push(root);
    const [sourceDevice, targetDevice] = await Promise.all([stat(os.tmpdir()), stat(root)]);
    return sourceDevice.dev === targetDevice.dev ? null : root;
  } catch {
    return null;
  }
}

async function writeSource(directory: string, name: string, content: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const sourcePath = path.join(directory, name);
  await writeFile(sourcePath, content);
  return sourcePath;
}

async function planFor(
  sourcePath: string,
  libraryRoot: string,
  seriesTitleRomaji = 'Yagate Kimi ni Naru',
): Promise<ImportPlan> {
  const sourceStat = await stat(sourcePath);
  return planImport({
    files: [{ path: sourcePath, size: sourceStat.size }],
    seriesTitleRomaji,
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

describe('placeFile — copy mode', () => {
  it('places an episode atomically, verifies both hashes and leaves the source alone', async () => {
    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'episode three payload',
    );
    const library = path.join(root, 'library');
    const plan = await planFor(source, library);
    const target = plan.episodes[0]!.targetPath;

    const result = await placeFile(plan, { mode: 'copy' });

    expect(result.placed).toHaveLength(1);
    expect(result.skipped).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.placed[0]).toMatchObject({
      sourcePath: source,
      targetPath: target,
      episodeNumber: 3,
      method: 'copy',
    });
    expect(result.totalBytes).toBe((await stat(source)).size);
    expect(existsSync(source)).toBe(true);
    expect(await readFile(source, 'utf8')).toBe('episode three payload');
    expect(await readFile(target, 'utf8')).toBe('episode three payload');
    expect(await sha256File(target)).toBe(await sha256File(source));
    expect(result.placed[0]!.sha256).toBe(await sha256File(source));

    const leftovers = (await readdir(path.dirname(target))).filter((name) =>
      name.endsWith('.part'),
    );
    expect(leftovers).toEqual([]);
  });

  it('treats an NTFS-style target on another device as a plain copy', async () => {
    const crossDeviceRoot = await makeCrossDeviceRoot();
    if (crossDeviceRoot === null) return;

    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'episode three payload across devices',
    );
    const plan = await planFor(source, path.join(crossDeviceRoot, 'animes'));

    const result = await placeFile(plan, { mode: 'copy' });

    expect(result.placed[0]!.method).toBe('copy');
    expect(await sha256File(plan.episodes[0]!.targetPath)).toBe(await sha256File(source));
    expect(existsSync(source)).toBe(true);
  });

  it('copies on auto when source and target are on different devices', async () => {
    const crossDeviceRoot = await makeCrossDeviceRoot();
    if (crossDeviceRoot === null) return;

    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'auto cross-device payload',
    );
    const plan = await planFor(source, path.join(crossDeviceRoot, 'animes'));

    const result = await placeFile(plan, { mode: 'auto' });

    expect(result.placed[0]!.method).toBe('copy');
    expect(await sha256File(plan.episodes[0]!.targetPath)).toBe(await sha256File(source));
  });
});

describe('placeFile — idempotency and conflicts', () => {
  it('skips every file on a second run (duplicate import)', async () => {
    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'episode three payload',
    );
    const plan = await planFor(source, path.join(root, 'library'));

    const first = await placeFile(plan, { mode: 'copy' });
    const second = await placeFile(plan, { mode: 'copy' });

    expect(first.placed).toHaveLength(1);
    expect(second.placed).toEqual([]);
    expect(second.skipped).toHaveLength(1);
    expect(second.skipped[0]).toMatchObject({
      targetPath: plan.episodes[0]!.targetPath,
      episodeNumber: 3,
      method: 'none',
    });
    expect(second.conflicts).toEqual([]);
    expect(second.totalBytes).toBe(0);
  });

  it('keeps a downloaded file in place with method none when the plan is in-place', async () => {
    const root = await makeTempRoot();
    const library = path.join(root, 'library');
    const series = path.join(library, 'Yagate Kimi ni Naru');
    const source = await writeSource(
      series,
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'already final payload',
    );
    const sourceStat = await stat(source);
    const plan = planImport({
      files: [{ path: source, size: sourceStat.size }],
      seriesTitleRomaji: 'Yagate Kimi ni Naru',
      season: 1,
      isSeasonPack: false,
      libraryRoot: library,
      keepSourceName: true,
    });

    const result = await placeFile(plan, { mode: 'copy' });

    expect(result.placed).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({
      sourcePath: source,
      targetPath: source,
      episodeNumber: 3,
      method: 'none',
    });
    expect(result.totalBytes).toBe(0);
    // Nothing was renamed into a season layout and the bytes are untouched.
    expect(await readFile(source, 'utf8')).toBe('already final payload');
    expect(await readdir(series)).toEqual([path.basename(source)]);
  });

  it('refuses to overwrite a target with different content and keeps the source', async () => {
    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'the real episode',
    );
    const plan = await planFor(source, path.join(root, 'library'));
    const target = plan.episodes[0]!.targetPath;
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, 'someone else episode');

    const result = await placeFile(plan, { mode: 'copy' });

    expect(result.placed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.conflicts).toEqual([{ path: target, reason: 'target_exists' }]);
    expect(await readFile(target, 'utf8')).toBe('someone else episode');
    expect(await readFile(source, 'utf8')).toBe('the real episode');
    expect(existsSync(source)).toBe(true);
  });

  it('writes nothing when a later episode of the plan clashes with an existing target', async () => {
    const root = await makeTempRoot();
    const firstSource = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 01 [1080p].mkv',
      'first episode payload',
    );
    const secondSource = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 02 [1080p].mkv',
      'second episode payload',
    );
    const library = path.join(root, 'library');
    const sources = [firstSource, secondSource];
    const plan = planImport({
      files: await Promise.all(
        sources.map(async (sourcePath) => ({
          path: sourcePath,
          size: (await stat(sourcePath)).size,
        })),
      ),
      seriesTitleRomaji: 'Yagate Kimi ni Naru',
      season: 1,
      isSeasonPack: false,
      libraryRoot: library,
    });
    const firstTarget = plan.episodes.find((episode) => episode.episodeNumber === 1)!.targetPath;
    const secondTarget = plan.episodes.find((episode) => episode.episodeNumber === 2)!.targetPath;
    await mkdir(path.dirname(secondTarget), { recursive: true });
    await writeFile(secondTarget, 'a different E02 already in the library');

    // ANTES: only the conflicting target exists; the writable episode has no file yet.
    expect(plan.episodes.map((episode) => episode.episodeNumber)).toEqual([1, 2]);
    expect(existsSync(firstTarget)).toBe(false);
    expect(await readFile(secondTarget, 'utf8')).toBe('a different E02 already in the library');

    const result = await placeFile(plan, { mode: 'copy' });

    // DEPOIS: the clash is reported, but the first episode was never written at all.
    expect(result.conflicts).toEqual([{ path: secondTarget, reason: 'target_exists' }]);
    expect(result.placed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(firstTarget)).toBe(false);
    const libraryEntries = await readdir(path.dirname(firstTarget));
    expect(libraryEntries).not.toContain(path.basename(firstTarget));
    expect(libraryEntries.filter((name) => name.endsWith('.part'))).toEqual([]);
    expect(await readFile(secondTarget, 'utf8')).toBe('a different E02 already in the library');
    expect(plan.episodes.every((episode) => existsSync(episode.sourcePath))).toBe(true);
  });
});

describe('placeFile — hardlink modes', () => {
  it('hardlinks on the same device in hardlink mode', async () => {
    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'hardlink payload',
    );
    const plan = await planFor(source, path.join(root, 'library'));

    const result = await placeFile(plan, { mode: 'hardlink' });

    expect(result.placed[0]!.method).toBe('hardlink');
    const [sourceStat, targetStat] = await Promise.all([
      stat(source),
      stat(plan.episodes[0]!.targetPath),
    ]);
    expect(targetStat.ino).toBe(sourceStat.ino);
    expect(await sha256File(plan.episodes[0]!.targetPath)).toBe(await sha256File(source));
  });

  it('hardlinks on auto when st_dev matches', async () => {
    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'auto same-device payload',
    );
    const plan = await planFor(source, path.join(root, 'library'));

    const result = await placeFile(plan, { mode: 'auto' });

    expect(result.placed[0]!.method).toBe('hardlink');
  });

  it('falls back to copying when a hardlink crosses devices (EXDEV)', async () => {
    const crossDeviceRoot = await makeCrossDeviceRoot();
    if (crossDeviceRoot === null) return;

    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'hardlink fallback payload',
    );
    const plan = await planFor(source, path.join(crossDeviceRoot, 'animes'));

    const result = await placeFile(plan, { mode: 'hardlink' });

    expect(result.placed[0]!.method).toBe('copy');
    expect(result.warnings.some((warning) => /hardlink unavailable/.test(warning))).toBe(true);
    expect(await sha256File(plan.episodes[0]!.targetPath)).toBe(await sha256File(source));
  });
});

describe('placeFile — plan warnings', () => {
  it('carries planning warnings into the result', async () => {
    const root = await makeTempRoot();
    const source = await writeSource(
      path.join(root, 'downloads'),
      '[Group] Yagate Kimi ni Naru - S01E01-E02 [1080p].mkv',
      'range payload',
    );
    const plan = await planFor(source, path.join(root, 'library'));

    const result = await placeFile(plan, { mode: 'copy' });

    expect(result.warnings).toEqual(plan.warnings);
    expect(result.warnings[0]).toContain('covers episodes 1-2');
  });
});
