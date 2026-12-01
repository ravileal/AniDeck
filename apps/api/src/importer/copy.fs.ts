/**
 * Filesystem primitives of the placement layer: hashing, atomic copy/link and the small probes the
 * planner's result depends on.
 *
 * Contract (docs/contracts.md §Import contract): copy through a `.part` sibling and `rename` it into
 * place, so readers never see half a file; verify size **and** sha256 on both sides before accepting
 * a placement. The source file is read-only to this module: nothing here deletes or moves it.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, link, rename, rm, stat } from 'node:fs/promises';
import type { ConflictReason } from './copy.types.js';

export class VerificationError extends Error {
  constructor(readonly reason: 'size_mismatch' | 'checksum_mismatch') {
    super(`verification failed: ${reason}`);
    this.name = 'VerificationError';
  }
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isLinkFallback(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'EXDEV' || code === 'EPERM' || code === 'EOPNOTSUPP' || code === 'ENOTSUP';
}

export async function pathExists(targetPath: string): Promise<boolean> {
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

export async function verifyPair(sourcePath: string, targetPath: string): Promise<string> {
  const [sourceStat, targetStat] = await Promise.all([stat(sourcePath), stat(targetPath)]);
  if (sourceStat.size !== targetStat.size) throw new VerificationError('size_mismatch');

  const [sourceHash, targetHash] = await Promise.all([
    sha256File(sourcePath),
    sha256File(targetPath),
  ]);
  if (sourceHash !== targetHash) throw new VerificationError('checksum_mismatch');
  return sourceHash;
}

export async function sameDevice(sourcePath: string, targetDirectory: string): Promise<boolean> {
  const [sourceStat, targetStat] = await Promise.all([stat(sourcePath), stat(targetDirectory)]);
  return sourceStat.dev === targetStat.dev;
}

/** Atomic hardlink: link to a temp name, then rename, so `auto` and `hardlink` share one path. */
export async function tryHardlink(sourcePath: string, targetPath: string): Promise<boolean> {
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

export async function copyAtomic(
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
