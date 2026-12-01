/**
 * Media view: the canonical name a media server can parse, without touching the library file.
 *
 * The anime stack downloads in-place (`ANIME_INPLACE=1`), so the library file keeps the torrent's
 * own name — `[Erai-raws] Mono - 01 (1920x1080 V_MPEG4 ISO AVC) [D4505F66].mkv`, often inside a
 * batch folder two levels deep. That is what keeps the torrent seeding, and it is exactly what
 * Plex and Jellyfin cannot read. Renaming it would break seeding, so the importer writes a second
 * view instead: when `MEDIA_LINKS_DIR` is set, every placed file gets a hardlink (fallback:
 * symlink) under `<MEDIA_LINKS_DIR>/<romaji>/<romaji> - S{ss}E{ee} - <title>.<ext>`.
 *
 * Two rules make the view safe to rebuild at any time:
 *
 * - a hardlink shares the inode, so the library file is never copied, moved or modified;
 * - nothing here overwrites: `link`/`symlink` fail with `EEXIST`, and an occupied path is reported
 *   as a `conflict` for the caller to log, never clobbered. Re-running an import is a no-op because
 *   the existing link resolves to the same inode as the target.
 */

import { link, lstat, mkdir, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import type { ImportResult } from './copy.types.js';
import type { ImportPlan } from './map.types.js';
import { buildTargetPath } from './naming.js';

/** The series half of the name: the romaji title, sanitised by `naming.ts`. */
export interface MediaLinkSeries {
  readonly romaji: string;
}

/** The episode half: season and number (padded, never truncated) and the optional title. */
export interface MediaLinkEpisode {
  readonly season: number;
  readonly episode: number;
  readonly title?: string | null;
}

export type MediaLinkStatus = 'hardlink' | 'symlink' | 'existing' | 'conflict';

export interface MediaLinkResult {
  readonly status: MediaLinkStatus;
  readonly path: string;
}

/**
 * Canonical media-view path. The file name is `buildTargetPath`'s — the named function is the only
 * place a filename is built, so the media view and the copy-mode library cannot drift apart.
 */
export function mediaLinkPath(
  mediaLinksRoot: string,
  series: MediaLinkSeries,
  episode: MediaLinkEpisode,
  extension: string,
): string {
  return buildTargetPath({
    libraryRoot: mediaLinksRoot,
    seriesTitleRomaji: series.romaji,
    season: episode.season,
    episodeNumber: episode.episode,
    title: episode.title,
    extension,
  });
}

/**
 * Filesystems that cannot hardlink across a boundary but can symlink: a separate media mount
 * (`EXDEV`), and the permission wall `EPERM` some filesystems (and Windows) raise instead.
 * `ENOSYS`/`EMLINK` are the same class of "no hardlinks here".
 */
const SYMLINK_FALLBACK_CODES: ReadonlySet<string> = new Set(['EXDEV', 'EPERM', 'ENOSYS', 'EMLINK']);

/** The POSIX code of a caught error, empty for anything that is not an errno object. */
const codeOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';

/** Same inode means the link already delivers this exact file, hardlinked or through a symlink. */
const sameInode = async (left: string, right: string): Promise<boolean> => {
  const [leftStat, rightStat] = await Promise.all([stat(left), stat(right)]);
  return leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino;
};

/**
 * What sits at `linkPath` right now: `null` when free, `existing` when it already resolves to
 * `target`, `conflict` for any other file (a dangling symlink included). `lstat` keeps a broken
 * symlink visible instead of answering `ENOENT`.
 */
const occupiedBy = async (target: string, linkPath: string): Promise<MediaLinkResult | null> => {
  try {
    await lstat(linkPath);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
  const status = (await sameInode(linkPath, target).catch(() => false)) ? 'existing' : 'conflict';
  return { status, path: linkPath };
};

/** `EEXIST` after a lost race: decide from what is actually on disk, never overwrite. */
const settleRace = async (target: string, linkPath: string): Promise<MediaLinkResult> => {
  const settled = await occupiedBy(target, linkPath);
  if (settled === null) throw new Error(`media view link vanished while linking ${linkPath}`);
  return settled;
};

/**
 * Hardlink `target` at `linkPath`, falling back to a symlink across devices and permission walls.
 * The caller's `target` is read-only here: it is never renamed, copied or removed.
 */
export async function linkIntoMediaView(
  target: string,
  linkPath: string,
): Promise<MediaLinkResult> {
  await mkdir(path.dirname(linkPath), { recursive: true });

  const occupied = await occupiedBy(target, linkPath);
  if (occupied !== null) return occupied;

  try {
    await link(target, linkPath);
    return { status: 'hardlink', path: linkPath };
  } catch (error) {
    return fallbackLink(target, linkPath, codeOf(error));
  }
}

/** The failure path of `linkIntoMediaView`: symlink when allowed, re-read the race, or rethrow. */
async function fallbackLink(
  target: string,
  linkPath: string,
  code: string,
): Promise<MediaLinkResult> {
  if (code === 'EEXIST') return settleRace(target, linkPath);
  if (!SYMLINK_FALLBACK_CODES.has(code))
    throw Object.assign(new Error(`link failed: ${code}`), { code });

  try {
    await symlink(target, linkPath);
    return { status: 'symlink', path: linkPath };
  } catch (symlinkError) {
    if (codeOf(symlinkError) === 'EEXIST') return settleRace(target, linkPath);
    throw symlinkError;
  }
}

/** One line per unexpected error, so a failed link is logged without failing the import. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Link every file the placement actually settled (placed or already identical) into the media
 * view, returning the placement result with any refusal folded into `warnings`.
 *
 * Conflicts and I/O errors are warnings on purpose: the library file is placed and seedable, and a
 * derived view that cannot be built must never turn that into a failed download.
 */
export async function applyMediaView(
  plan: ImportPlan,
  result: ImportResult,
  mediaLinksRoot: string | undefined,
): Promise<ImportResult> {
  if (mediaLinksRoot === undefined) return result;

  const links: MediaLinkResult[] = [];
  const warnings: string[] = [];

  for (const file of [...result.placed, ...result.skipped]) {
    const linkPath = mediaLinkPath(
      mediaLinksRoot,
      { romaji: plan.seriesTitleRomaji },
      { season: plan.season, episode: file.episodeNumber, title: file.title },
      path.extname(file.targetPath),
    );
    try {
      const linked = await linkIntoMediaView(file.targetPath, linkPath);
      if (linked.status === 'conflict') {
        warnings.push(`media view keeps an unrelated file at ${linkPath}`);
        continue;
      }
      links.push(linked);
    } catch (error) {
      warnings.push(`media view link failed for ${file.targetPath}: ${messageOf(error)}`);
    }
  }

  result.warnings.push(...warnings);
  return result;
}
