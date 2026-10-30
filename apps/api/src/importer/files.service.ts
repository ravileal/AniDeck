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

/** How deep the fallback title search walks below `DOWNLOADS_PATH` (anime/<name> is depth 2). */
export const DEFAULT_SEARCH_DEPTH = 6;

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

/**
 * Breadth-first search for a directory whose basename matches `name` exactly, stopping after
 * `maxDepth` levels. Used when neither the payload `dir` nor the conventional
 * `DOWNLOADS_PATH/anime/<name>` exists (Transmission may have moved the finished torrent).
 */
export async function findDirectoryByName(
  root: string,
  name: string,
  maxDepth: number = DEFAULT_SEARCH_DEPTH,
): Promise<string | null> {
  const wanted = name.trim();
  if (wanted === '') return null;

  let level = [path.resolve(root)];
  for (let depth = 0; depth <= maxDepth && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (const current of level) {
      if (path.basename(current) === wanted && depth > 0) return current;
      let entries;
      try {
        entries = await readdir(current, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') continue;
        throw error;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) next.push(path.join(current, entry.name));
      }
    }
    level = next;
  }

  return null;
}
