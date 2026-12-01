import { readdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * The bounded title search of the importer (task T6.2).
 *
 * Used when neither the payload `dir` nor the conventional `DOWNLOADS_PATH/anime/<name>` exists
 * (Transmission may have moved the finished torrent): a breadth-first walk for a directory whose
 * basename matches the release name exactly, stopping after a fixed number of levels. Read-only.
 */

/** How deep the fallback title search walks below `DOWNLOADS_PATH` (anime/<name> is depth 2). */
export const DEFAULT_SEARCH_DEPTH = 6;

const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | undefined)?.code;

/**
 * Breadth-first search for a directory whose basename matches `name` exactly, stopping after
 * `maxDepth` levels.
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
    for (const current of level) {
      if (depth > 0 && path.basename(current) === wanted) return current;
    }
    const next: string[] = [];
    for (const current of level) next.push(...(await subdirectoriesOf(current)));
    level = next;
  }

  return null;
}

/**
 * The directory entries one level down, as paths; an unreadable-but-gone path answers none (a
 * mount can vanish mid-walk) while any other error still propagates.
 */
async function subdirectoriesOf(current: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(current, entry.name));
}
