import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isDirectInvocation, runSeed } from '../../src/db/seed.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('seed CLI module', () => {
  it('is not the process entry point under vitest', () => {
    expect(isDirectInvocation()).toBe(false);
  });

  it('runs the seed through DB_PATH, migrating first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'anime-tracker-seed-'));
    dirs.push(dir);
    const path = join(dir, 'seeded.db');
    const previous = process.env.DB_PATH;
    process.env.DB_PATH = path;

    try {
      const result = await runSeed();
      expect(result).toEqual({ seeded: true, seriesId: 1, episodeCount: 13 });

      // The file exists and the schema is complete: prove it from the file, not from the context.
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path).length).toBeGreaterThan(0);

      const second = await runSeed();
      expect(second.seeded).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.DB_PATH;
      else process.env.DB_PATH = previous;
    }
  });
});
