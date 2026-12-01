import type { Logger } from '@nestjs/common';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  LIBRARY_MIN_FILE_BYTES,
  LibraryScanError,
  isIgnoredDirectory,
  isIgnoredFile,
  isVideoFile,
} from './library-scan.rules.js';

/**
 * The filesystem half of the library scan (T36): which first-level folders are series candidates
 * and which files below them are episodes.
 *
 * Strictly read-only — no copy, no rename, no delete, not even a directory creation. One unreadable
 * subdirectory is skipped (permissions, a mount that vanished mid-walk) so it cannot abandon the
 * other two hundred series; only a missing root is a hard failure.
 */

/** One file the scan will try to place. */
export interface CandidateFile {
  readonly path: string;
  readonly size: number;
}

/** First-level directories: the series candidates. A missing root is the only hard failure. */
export const listSeriesFolders = async (
  root: string,
  logger: Logger,
): Promise<{ name: string; path: string }[]> => {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    logger.warn(`library path ${root} cannot be read`);
    throw new LibraryScanError('library_path_missing');
  }

  return entries
    .filter((entry) => entry.isDirectory() && !isIgnoredDirectory(entry.name))
    .map((entry) => ({ name: entry.name, path: path.join(root, entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name));
};

/** Recursive video-file listing with the size and sample filters, sorted for a stable report. */
export const listCandidates = async (folder: string, logger: Logger): Promise<CandidateFile[]> => {
  const found: CandidateFile[] = [];

  const walk = async (current: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      logger.warn(`skipping unreadable directory ${current}`);
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!isIgnoredDirectory(entry.name)) await walk(fullPath);
        continue;
      }
      if (!entry.isFile() || !isVideoFile(entry.name) || isIgnoredFile(entry.name)) continue;

      const stats = await stat(fullPath);
      if (stats.size < LIBRARY_MIN_FILE_BYTES) continue;
      found.push({ path: fullPath, size: stats.size });
    }
  };

  await walk(folder);
  return found.sort((left, right) => left.path.localeCompare(right.path));
};
