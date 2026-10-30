import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { placeFile, sha256File } from '../../src/importer/copy.js';
import { planImport } from '../../src/importer/map.js';

/**
 * T6.1 acceptance, kept as an executable test: a real tmp source dir, the committed fake `.mkv`
 * fixture, a real library root, first run places, second run skips. The `console.log` block is the
 * on-disk evidence quoted in the task report; assertions are the contract.
 */

const fixtureRoot = fileURLToPath(new URL('../../../../fixtures/importer/', import.meta.url));
const temporaryDirectories: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'anime-importer-acceptance-'));
  temporaryDirectories.push(root);
  return root;
}

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(fullPath)));
    } else {
      files.push(fullPath);
    }
  }
  return files.sort();
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('T6.1 acceptance', () => {
  it('places a real fake episode under the flat romaji layout and skips it on the second run', async () => {
    const root = await makeTempRoot();
    const downloads = path.join(root, 'downloads');
    const library = path.join(root, 'animes');
    await mkdir(downloads, { recursive: true });

    const names = [
      '[Group] Yagate Kimi ni Naru - 03 [1080p].mkv',
      '[Group] Yagate Kimi ni Naru - 04 [1080p].mkv',
    ];
    const files = [];
    for (const name of names) {
      const sourcePath = path.join(downloads, name);
      await copyFile(path.join(fixtureRoot, name), sourcePath);
      files.push({ path: sourcePath, size: (await stat(sourcePath)).size });
    }

    const plan = planImport({
      files,
      seriesTitleRomaji: 'Yagate Kimi ni Naru',
      season: 1,
      isSeasonPack: false,
      libraryRoot: library,
    });
    const first = await placeFile(plan, { mode: 'copy' });

    const expected = path.join(
      library,
      'Yagate Kimi ni Naru',
      'Yagate Kimi ni Naru - S01E03 - Episode 3.mkv',
    );
    expect(first.placed).toHaveLength(2);
    expect(existsSync(expected)).toBe(true);

    const sourceThree = path.join(downloads, names[0]!);
    const [sourceHash, targetHash] = await Promise.all([
      sha256File(sourceThree),
      sha256File(expected),
    ]);
    expect(targetHash).toBe(sourceHash);

    const onDisk = await listFiles(library);
    console.log(`find ${library} -type f`);
    for (const file of onDisk) console.log(file);
    console.log(`sha256 source      ${sourceHash}  ${sourceThree}`);
    console.log(`sha256 target      ${targetHash}  ${expected}`);

    const second = await placeFile(plan, { mode: 'copy' });
    expect(second.placed).toEqual([]);
    expect(second.skipped).toHaveLength(2);

    console.log(`second run: placed=${second.placed.length} skipped=${second.skipped.length}`);
  });
});
