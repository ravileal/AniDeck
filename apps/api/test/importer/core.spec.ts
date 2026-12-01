import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ImporterCore } from '../../src/importer/index.js';

const temporaryDirectories: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'anime-importer-core-'));
  temporaryDirectories.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function makeSource(root: string, name: string, content: string): Promise<string> {
  const directory = path.join(root, 'downloads');
  await mkdir(directory, { recursive: true });
  const sourcePath = path.join(directory, name);
  await writeFile(sourcePath, content);
  return sourcePath;
}

const inputFor = (sourcePath: string, size: number) => ({
  files: [{ path: sourcePath, size }],
  seriesTitleRomaji: 'Yagate Kimi ni Naru',
  season: 1,
  isSeasonPack: false,
});

describe('ImporterCore', () => {
  it('builds plans against the configured library root and defaults to copy mode', async () => {
    const root = await makeTempRoot();
    const source = await makeSource(
      root,
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'core payload',
    );
    const library = path.join(root, 'library');
    const core = new ImporterCore({ libraryPath: library });

    expect(core.mode).toBe('copy');
    const plan = core.plan(inputFor(source, (await stat(source)).size));

    expect(plan.episodes[0]!.targetPath).toBe(
      path.join(library, 'Yagate Kimi ni Naru', 'Yagate Kimi ni Naru - S01E03 - Episode 3.mkv'),
    );

    const result = await core.place(plan);

    expect(result.placed).toHaveLength(1);
    expect(result.placed[0]!.method).toBe('copy');
    expect(existsSync(plan.episodes[0]!.targetPath)).toBe(true);
    expect(await readFile(plan.episodes[0]!.targetPath, 'utf8')).toBe('core payload');
  });

  it('plans and places in one call through import(), with a per-call mode override', async () => {
    const root = await makeTempRoot();
    const source = await makeSource(
      root,
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'core import payload',
    );
    const library = path.join(root, 'library');
    const core = new ImporterCore({ libraryPath: library, importMode: 'hardlink' });

    const result = await core.import(inputFor(source, (await stat(source)).size), { mode: 'copy' });

    expect(result.placed[0]!.method).toBe('copy');
    expect(existsSync(result.placed[0]!.targetPath)).toBe(true);
  });

  it('honours an explicit libraryRoot override on a single plan', async () => {
    const root = await makeTempRoot();
    const source = await makeSource(
      root,
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      'override payload',
    );
    const core = new ImporterCore({ libraryPath: path.join(root, 'default-library') });
    const override = path.join(root, 'override-library');

    const plan = core.plan({
      ...inputFor(source, (await stat(source)).size),
      libraryRoot: override,
    });

    expect(plan.episodes[0]!.targetPath.startsWith(override)).toBe(true);
    expect(plan.episodes[0]!.targetPath).not.toContain('default-library');
  });
});
