/**
 * Filesystem layer: place a plan's files into the library.
 *
 * Contract (docs/contracts.md §Import contract):
 * - copy through a `.part` sibling and `rename` it into place, so readers never see half a file;
 * - hardlink only when the caller says so (`hardlink`) or `auto` proves `st_dev` matches;
 * - verify size **and** sha256 on both sides before accepting a placement;
 * - an existing identical target is `skipped` (idempotent), a different one is a `conflict` and is
 *   never overwritten or deleted.
 *
 * The source file is read-only to this module: nothing here deletes or moves it.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, link, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ImportPlan, PlannedEpisode } from './map.js';

export type ImportMode = 'copy' | 'hardlink' | 'auto';

export interface PlaceOptions {
  readonly mode: ImportMode;
}

export type PlacementMethod = 'copy' | 'hardlink' | 'none';

export interface PlacedFile extends PlannedEpisode {
  readonly size: number;
  readonly sha256: string;
  readonly method: PlacementMethod;
}

export type ConflictReason = 'target_exists' | 'size_mismatch' | 'checksum_mismatch';

export interface ImportConflict {
  readonly path: string;
  readonly reason: ConflictReason;
}

export interface ImportResult {
  readonly placed: PlacedFile[];
  readonly skipped: PlacedFile[];
  readonly conflicts: ImportConflict[];
  readonly warnings: string[];
  /** Bytes actually written by this run; skipped files add nothing. */
  totalBytes: number;
}

class VerificationError extends Error {
  constructor(readonly reason: 'size_mismatch' | 'checksum_mismatch') {
    super(`verification failed: ${reason}`);
    this.name = 'VerificationError';
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isLinkFallback(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'EXDEV' || code === 'EPERM' || code === 'EOPNOTSUPP' || code === 'ENOTSUP';
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/** Streaming sha256 so a 20 GB episode never has to be buffered in memory. */
export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

async function verifyPair(sourcePath: string, targetPath: string): Promise<string> {
  const [sourceStat, targetStat] = await Promise.all([stat(sourcePath), stat(targetPath)]);
  if (sourceStat.size !== targetStat.size) throw new VerificationError('size_mismatch');

  const [sourceHash, targetHash] = await Promise.all([
    sha256File(sourcePath),
    sha256File(targetPath),
  ]);
  if (sourceHash !== targetHash) throw new VerificationError('checksum_mismatch');
  return sourceHash;
}

async function sameDevice(sourcePath: string, targetDirectory: string): Promise<boolean> {
  const [sourceStat, targetStat] = await Promise.all([stat(sourcePath), stat(targetDirectory)]);
  return sourceStat.dev === targetStat.dev;
}

/** Atomic hardlink: link to a temp name, then rename, so `auto` and `hardlink` share one path. */
async function tryHardlink(sourcePath: string, targetPath: string): Promise<boolean> {
  const temporaryPath = `${targetPath}.${randomUUID()}.part`;
  try {
    await link(sourcePath, temporaryPath);
    await rename(temporaryPath, targetPath);
    return true;
  } catch (error) {
    await rm(temporaryPath, { force: true });
    if (isLinkFallback(error)) return false;
    throw error;
  }
}

async function copyAtomic(
  sourcePath: string,
  targetPath: string,
): Promise<{ sha256: string } | { conflict: ConflictReason }> {
  const temporaryPath = `${targetPath}.${randomUUID()}.part`;
  try {
    await copyFile(sourcePath, temporaryPath);
    const sha256 = await verifyPair(sourcePath, temporaryPath);
    await rename(temporaryPath, targetPath);
    return { sha256 };
  } catch (error) {
    await rm(temporaryPath, { force: true });
    if (error instanceof VerificationError) return { conflict: error.reason };
    throw error;
  }
}

async function placeOne(
  episode: PlannedEpisode,
  mode: ImportMode,
  result: ImportResult,
): Promise<void> {
  const sourceStat = await stat(episode.sourcePath);

  // In-place import (`ANIME_INPLACE=1`): the plan points the target at the downloaded file itself,
  // so there is nothing to copy or rename. Hash it once as evidence and report `none`.
  if (path.resolve(episode.sourcePath) === path.resolve(episode.targetPath)) {
    result.skipped.push({
      ...episode,
      size: sourceStat.size,
      sha256: await sha256File(episode.sourcePath),
      method: 'none',
    });
    return;
  }

  if (await pathExists(episode.targetPath)) {
    const [sourceHash, targetHash] = await Promise.all([
      sha256File(episode.sourcePath),
      sha256File(episode.targetPath),
    ]);
    if (sourceHash === targetHash) {
      result.skipped.push({
        ...episode,
        size: sourceStat.size,
        sha256: sourceHash,
        method: 'none',
      });
    } else {
      result.conflicts.push({ path: episode.targetPath, reason: 'target_exists' });
    }
    return;
  }

  await mkdir(path.dirname(episode.targetPath), { recursive: true });

  let method: 'copy' | 'hardlink' = 'copy';
  if (mode === 'hardlink' || mode === 'auto') {
    const shouldLink =
      mode === 'hardlink' ||
      (await sameDevice(episode.sourcePath, path.dirname(episode.targetPath)));
    if (shouldLink) {
      if (await tryHardlink(episode.sourcePath, episode.targetPath)) {
        method = 'hardlink';
      } else {
        result.warnings.push(
          `hardlink unavailable for ${episode.sourcePath}; copied across devices instead`,
        );
      }
    }
  }

  if (method === 'copy') {
    const copied = await copyAtomic(episode.sourcePath, episode.targetPath);
    if ('conflict' in copied) {
      result.conflicts.push({ path: episode.targetPath, reason: copied.conflict });
      return;
    }
    result.placed.push({
      ...episode,
      size: sourceStat.size,
      sha256: copied.sha256,
      method,
    });
  } else {
    const sha256 = await verifyPair(episode.sourcePath, episode.targetPath);
    result.placed.push({ ...episode, size: sourceStat.size, sha256, method });
  }

  result.totalBytes += sourceStat.size;
}

/**
 * Place every planned episode. Per-file conflicts and skips are collected; an unexpected I/O error
 * (permissions, source vanished) throws so the queue layer can mark the import failed.
 */
export async function placeFile(
  plan: ImportPlan,
  options: PlaceOptions = { mode: 'auto' },
): Promise<ImportResult> {
  const result: ImportResult = {
    placed: [],
    skipped: [],
    conflicts: [],
    warnings: [...plan.warnings],
    totalBytes: 0,
  };

  for (const episode of plan.episodes) {
    await placeOne(episode, options.mode, result);
  }

  return result;
}
