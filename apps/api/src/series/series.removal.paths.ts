import { rmdir, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Logger } from '@nestjs/common';
import type { EpisodeFile } from '../db/types.js';
import { describe, isMissingFileError } from './series.errors.js';

/**
 * Every filesystem decision a delete makes, in one module (T96).
 *
 * The rule is the same for the four callers — the series delete, the episode delete, the payload
 * copy and the prune — so it lives in one place: a path is only ever unlinked when it is inside a
 * root the stack configured, and a directory is only ever removed by `rmdir` (an empty one), never
 * recursively. `series.removal.support.ts` re-exports these for the callers that predate them.
 */

/**
 * True when `target` is inside `root` (lexical check, the path does not have to exist).
 *
 * One rule for every unlink guard: the library delete, the download-payload delete and the empty
 * directory prune all ask the same question, so a path that passes one cannot slip past another. An
 * absent/blank root answers `false` — a stack with no downloads directory configured owns nothing
 * under it.
 */
export const isInsideRoot = (root: string, target: string): boolean => {
  if (typeof root !== 'string' || root.trim() === '') return false;
  if (target.trim() === '') return false;
  const resolvedRoot = resolve(root);
  const absolute = resolve(target);
  const path = relative(resolvedRoot, absolute);
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
};

/** True when `target` is inside `libraryRoot`; every library unlink passes this test. */
export const isInsideLibrary = (libraryRoot: string, target: string): boolean =>
  isInsideRoot(libraryRoot, target);

/** The same guard for the download tree: a torrent payload is only ever unlinked below it. */
export const isInsideDownloads = (downloadsRoot: string, target: string): boolean =>
  isInsideRoot(downloadsRoot, target);

/**
 * The torrent payload of an `episode_files` row, or `null` when there is nothing extra to delete.
 *
 * `source_path` is the path the client wrote, which the importer may have renamed on the way to the
 * library; in-place mode writes the same path on both sides, and a scan-adopted row writes the
 * library path twice, so those cases have nothing extra to unlink.
 */
export const payloadPathOf = (file: Pick<EpisodeFile, 'path' | 'sourcePath'>): string | null => {
  const source = file.sourcePath ?? null;
  return source !== null && source !== file.path ? source : null;
};

/**
 * Unlink one path with the delete's ENOENT rule: a row can outlive its file (manual cleanup), and
 * "already gone" is still "removed"; any other failure is logged and reported as not removed.
 */
export const unlinkIfPresent = async (
  logger: Pick<Logger, 'log' | 'warn'>,
  path: string,
  label: string,
  subject: string,
): Promise<boolean> => {
  try {
    await unlink(path);
    logger.log(`removal: unlinked ${label} ${path} (${subject})`);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      logger.log(
        `removal: ${label} ${path} was already gone (ENOENT), counted as removed (${subject})`,
      );
      return true;
    }
    logger.warn(`removal: could not unlink ${label} ${path}: ${describe(error)}`);
    return false;
  }
};

/**
 * Removes the directories a delete just emptied, deepest first, and nothing else (T96).
 *
 * `rmdir` is the whole safety net: a directory that still holds anything — the neighbour episode,
 * the user's own subtitle file, the `.torrent` sidecar — answers `ENOTEMPTY` and stops the walk for
 * that branch, so a delete can never take a sibling with it. A path that is not inside `root`, or is
 * one of the `protected` roots (the library itself, the shared `downloads/anime` folder), is never
 * a candidate: those names belong to the stack, not to one series.
 *
 * Returns how many directories it removed, which is only ever a log/telemetry number.
 */
export const pruneEmptyDirectories = async (
  logger: Pick<Logger, 'log'>,
  options: { readonly root: string; readonly protected?: readonly string[] },
  starts: readonly string[],
): Promise<number> => {
  if (typeof options.root !== 'string' || options.root.trim() === '') return 0;
  const root = resolve(options.root);
  const forbidden = new Set([root, ...(options.protected ?? []).map((entry) => resolve(entry))]);
  let removed = 0;
  for (const start of new Set(starts)) {
    let candidate = resolve(start);
    while (isInsideRoot(root, candidate) && !forbidden.has(candidate)) {
      try {
        await rmdir(candidate);
      } catch {
        // ENOTEMPTY (a sibling stayed) and ENOENT (another delete got there first) both mean the
        // walk is done for this branch: going further up would touch a directory this delete does
        // not own.
        break;
      }
      removed += 1;
      logger.log(`removal: dropped the empty directory ${candidate}`);
      candidate = dirname(candidate);
    }
  }
  return removed;
};

/**
 * Unlinks the library copy of one episode file and, when the row names a torrent payload, that copy
 * too (T96). The library unlink is the contract (a non-ENOENT failure throws, exactly as before);
 * the payload is best effort, because the library file is already gone and failing here would leave
 * the episode row claiming a file the user removed.
 */
export const unlinkEpisodeCopies = async (
  deps: {
    readonly logger: Pick<Logger, 'log' | 'warn'>;
    readonly config: { readonly downloadsPath: string };
  },
  file: Pick<EpisodeFile, 'path' | 'sourcePath'>,
  subject: string,
): Promise<void> => {
  try {
    await unlink(file.path);
    deps.logger.log(`removal: unlinked file ${file.path} (${subject})`);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    deps.logger.log(
      `removal: file ${file.path} was already gone (ENOENT), counted as removed (${subject})`,
    );
  }

  const payload = payloadPathOf(file);
  if (payload === null) return;
  if (!isInsideDownloads(deps.config.downloadsPath, payload)) {
    deps.logger.warn(
      `removal: leaving the payload ${payload} alone, outside DOWNLOADS_PATH (${deps.config.downloadsPath})`,
    );
    return;
  }
  if (!(await unlinkIfPresent(deps.logger, payload, 'payload', subject))) return;
  await pruneEmptyDirectories(
    deps.logger,
    { root: deps.config.downloadsPath, protected: [joinAnime(deps.config.downloadsPath)] },
    [dirname(payload)],
  );
};

/** `<downloads>/anime`, the shared landing folder no prune may remove. */
const joinAnime = (downloadsPath: string): string => resolve(downloadsPath, 'anime');
