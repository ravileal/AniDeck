import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { PlannedEpisode } from './map.types.js';
import type { ImportMode, ImportResult } from './copy.types.js';
import {
  copyAtomic,
  pathExists,
  sameDevice,
  sha256File,
  tryHardlink,
  verifyPair,
} from './copy.fs.js';

/**
 * Placement of one planned episode: in-place, an existing target, the method choice and the write.
 *
 * Per-file conflicts and skips are collected in the result; an unexpected I/O error (permissions,
 * source vanished) throws so the queue layer can mark the import failed.
 */

/** The in-place case: the plan points the target at the downloaded file itself. */
async function skipInPlace(
  episode: PlannedEpisode,
  size: number,
  result: ImportResult,
): Promise<boolean> {
  if (path.resolve(episode.sourcePath) !== path.resolve(episode.targetPath)) return false;
  // Nothing to copy or rename: hash it once as evidence and report `none`.
  result.skipped.push({
    ...episode,
    size,
    sha256: await sha256File(episode.sourcePath),
    method: 'none',
  });
  return true;
}

/** An existing target: identical is an idempotent skip, different is a conflict never overwritten. */
async function settleExisting(
  episode: PlannedEpisode,
  size: number,
  result: ImportResult,
): Promise<boolean> {
  if (!(await pathExists(episode.targetPath))) return false;

  const [sourceHash, targetHash] = await Promise.all([
    sha256File(episode.sourcePath),
    sha256File(episode.targetPath),
  ]);
  if (sourceHash === targetHash) {
    result.skipped.push({ ...episode, size, sha256: sourceHash, method: 'none' });
  } else {
    result.conflicts.push({ path: episode.targetPath, reason: 'target_exists' });
  }
  return true;
}

/** The placement method: a hardlink when asked for and possible, a copy otherwise. */
async function chooseMethod(
  episode: PlannedEpisode,
  mode: ImportMode,
  result: ImportResult,
): Promise<'copy' | 'hardlink'> {
  if (mode === 'copy') return 'copy';
  const shouldLink =
    mode === 'hardlink' || (await sameDevice(episode.sourcePath, path.dirname(episode.targetPath)));
  if (!shouldLink) return 'copy';

  if (await tryHardlink(episode.sourcePath, episode.targetPath)) return 'hardlink';
  result.warnings.push(
    `hardlink unavailable for ${episode.sourcePath}; copied across devices instead`,
  );
  return 'copy';
}

/** Write the placement with the chosen method and record it (or the conflict it produced). */
async function placeWith(
  episode: PlannedEpisode,
  method: 'copy' | 'hardlink',
  size: number,
  result: ImportResult,
): Promise<void> {
  if (method === 'copy') {
    const copied = await copyAtomic(episode.sourcePath, episode.targetPath);
    if ('conflict' in copied) {
      result.conflicts.push({ path: episode.targetPath, reason: copied.conflict });
      return;
    }
    result.placed.push({ ...episode, size, sha256: copied.sha256, method });
    return;
  }

  const sha256 = await verifyPair(episode.sourcePath, episode.targetPath);
  result.placed.push({ ...episode, size, sha256, method });
}

export async function placeOne(
  episode: PlannedEpisode,
  mode: ImportMode,
  result: ImportResult,
): Promise<void> {
  const sourceStat = await stat(episode.sourcePath);

  if (await skipInPlace(episode, sourceStat.size, result)) return;
  if (await settleExisting(episode, sourceStat.size, result)) return;

  await mkdir(path.dirname(episode.targetPath), { recursive: true });
  const method = await chooseMethod(episode, mode, result);
  await placeWith(episode, method, sourceStat.size, result);

  result.totalBytes += sourceStat.size;
}
