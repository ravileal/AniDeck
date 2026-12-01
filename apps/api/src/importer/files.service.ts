/**
 * Filesystem helpers for the importer (task T6.2).
 *
 * The copy layer (`copy.ts`) already knows how to verify a placed file; this module only answers
 * the questions the event layer asks before planning: does this directory exist, is a payload path
 * safely inside `DOWNLOADS_PATH`, and which video files are in this torrent directory.
 *
 * Everything is read-only. Nothing here moves, deletes or creates a file.
 */

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { sha256File } from './copy.js';
import { isVideoFile } from './map.js';
import type { ImportFile } from './map.js';

/** Re-exported so callers (and tests) have one import for the file-side helpers. */
export { sha256File };

const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | undefined)?.code;

/** `stat` without the throw: a missing/inaccessible path is simply "no". */
export async function directoryExists(targetPath: string): Promise<boolean> {
  return (await pathKind(targetPath)) === 'directory';
}

export type PathKind = 'file' | 'directory' | null;

/** Distinguishes the two shapes a download can have (multi-file dir vs single-file torrent). */
export async function pathKind(targetPath: string): Promise<PathKind> {
  try {
    const stats = await stat(targetPath);
    if (stats.isDirectory()) return 'directory';
    if (stats.isFile()) return 'file';
    return null;
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return null;
    throw error;
  }
}

/** One video file as an `ImportFile`, or `null` when it vanished or is not a video. */
export async function describeVideoFile(filePath: string): Promise<ImportFile | null> {
  if (!isVideoFile(filePath)) return null;
  const stats = await stat(filePath);
  return { path: filePath, size: stats.size };
}

/**
 * True when `candidate` is `root` itself or lives below it. Both sides are resolved first, so
 * `../outside` and a sibling whose name merely starts with the root name are rejected.
 */
export function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Recursively lists every video file with its byte size, sorted by path for a stable plan. */
export async function listVideoFiles(directory: string): Promise<ImportFile[]> {
  const found: ImportFile[] = [];

  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && isVideoFile(entry.name)) {
        const stats = await stat(fullPath);
        found.push({ path: fullPath, size: stats.size });
      }
    }
  };

  await walk(directory);
  return found.sort((left, right) => left.path.localeCompare(right.path));
}

/** The bounded title search lives in its own module; re-exported for one import site. */
export { DEFAULT_SEARCH_DEPTH, findDirectoryByName } from './files.search.js';
