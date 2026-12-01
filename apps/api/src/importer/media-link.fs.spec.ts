import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The filesystem half of the media view.
 *
 * Two guarantees matter and both are asserted against a real temporary directory: the library file
 * is never copied, moved or overwritten (a hardlink shares its inode), and an occupied link path is
 * a conflict, never a silent clobber. The cross-device fallback is forced through the mocked
 * `fs.link` because the test cannot mount a second filesystem.
 */

const control = vi.hoisted(() => ({ failLinkWith: '' }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    link: async (existingPath: string, newPath: string) => {
      if (control.failLinkWith !== '') {
        const code = control.failLinkWith;
        control.failLinkWith = '';
        throw Object.assign(new Error(`link failed: ${code}`), { code });
      }
      return actual.link(existingPath, newPath);
    },
  };
});

import { linkIntoMediaView } from './media-link.js';

const roots: string[] = [];

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'anime-media-link-'));
  roots.push(root);
  return root;
};

const makeTarget = async (root: string, content = 'episode bytes'): Promise<string> => {
  const target = path.join(root, 'library', '[Group] Show - 03 [1080p].mkv');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
};

afterEach(async () => {
  control.failLinkWith = '';
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('linkIntoMediaView', () => {
  it('hardlinks the target under the canonical name, creating the series folder', async () => {
    const root = await makeRoot();
    const target = await makeTarget(root);
    const linkPath = path.join(root, 'media-links', 'Show', 'Show - S01E03 - Episode 3.mkv');

    const result = await linkIntoMediaView(target, linkPath);

    expect(result).toEqual({ status: 'hardlink', path: linkPath });
    expect(await readFile(linkPath, 'utf8')).toBe('episode bytes');
    const [linkStat, targetStat] = await Promise.all([stat(linkPath), stat(target)]);
    expect(linkStat.ino).toBe(targetStat.ino);
    expect(linkStat.dev).toBe(targetStat.dev);
  });

  it('is a no-op when the link already points at the target', async () => {
    const root = await makeRoot();
    const target = await makeTarget(root);
    const linkPath = path.join(root, 'media-links', 'Show', 'Show - S01E03 - Episode 3.mkv');

    await linkIntoMediaView(target, linkPath);
    const second = await linkIntoMediaView(target, linkPath);

    expect(second).toEqual({ status: 'existing', path: linkPath });
    expect((await stat(linkPath)).ino).toBe((await stat(target)).ino);
  });

  it('refuses to overwrite a different file already at the link path', async () => {
    const root = await makeRoot();
    const target = await makeTarget(root);
    const linkPath = path.join(root, 'media-links', 'Show', 'Show - S01E03 - Episode 3.mkv');
    await mkdir(path.dirname(linkPath), { recursive: true });
    await writeFile(linkPath, 'someone else');

    const result = await linkIntoMediaView(target, linkPath);

    expect(result).toEqual({ status: 'conflict', path: linkPath });
    expect(await readFile(linkPath, 'utf8')).toBe('someone else');
    expect(await readFile(target, 'utf8')).toBe('episode bytes');
  });

  it.each(['EXDEV', 'EPERM'])('falls back to a symlink when link fails with %s', async (code) => {
    const root = await makeRoot();
    const target = await makeTarget(root);
    const linkPath = path.join(root, 'media-links', 'Show', 'Show - S01E03 - Episode 3.mkv');

    control.failLinkWith = code;
    const result = await linkIntoMediaView(target, linkPath);

    expect(result).toEqual({ status: 'symlink', path: linkPath });
    expect(await readlink(linkPath)).toBe(target);
    expect(await readFile(linkPath, 'utf8')).toBe('episode bytes');
    expect(existsSync(target)).toBe(true);
  });

  it('propagates an error that is neither cross-device nor a permission wall', async () => {
    const root = await makeRoot();
    const target = await makeTarget(root);
    const linkPath = path.join(root, 'media-links', 'Show', 'Show - S01E03 - Episode 3.mkv');

    control.failLinkWith = 'EIO';

    await expect(linkIntoMediaView(target, linkPath)).rejects.toThrow(/EIO/);
    expect(existsSync(linkPath)).toBe(false);
  });
});
