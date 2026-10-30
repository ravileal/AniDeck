/**
 * Target-path builder for the importer.
 *
 * Production layout (plan §7, feature F13) is deliberately flat:
 *
 *   <root>/<romaji>/<romaji> - S{ss}E{ee} - <title>.<ext>
 *
 * There is **no** `Season 01` folder. The same function backs both the planner and the
 * acceptance script, so a path shown in an `ImportPlan` is exactly the path that will be written.
 *
 * Everything here is pure: no clock, no filesystem, no environment reads.
 */

import path from 'node:path';

/** Titles are clipped after sanitisation; long release names otherwise blow past filesystem limits. */
export const TITLE_MAX_LENGTH = 120;

/** Characters Windows/NTFS and the SMB share refuse; the library lives on an NTFS mount. */
const FORBIDDEN_CHARACTERS = /[/\\:*?"<>|]/g;
const WHITESPACE = /\s+/g;

/** Replace the forbidden set with `-`, collapse runs of whitespace, trim the ends. */
export function sanitizeSegment(value: string): string {
  return value.replace(FORBIDDEN_CHARACTERS, '-').replace(WHITESPACE, ' ').trim();
}

/** Two-digit minimum padding (`3` -> `03`, `10` -> `10`), shared with `episodeKey`. */
export function pad2(value: number): string {
  const rounded = Number.isFinite(value) ? Math.trunc(value) : 0;
  return String(Math.max(0, rounded)).padStart(2, '0');
}

/** `MKV`, `.mkv`, ` mkv ` -> `mkv`; an absent extension falls back to the source default. */
export function normalizeExtension(extension: string | null | undefined): string {
  const cleaned = (extension ?? '').trim().replace(/^\.+/, '').toLowerCase();
  return /^[a-z0-9]+$/.test(cleaned) ? cleaned : 'mkv';
}

/**
 * Episode title used in the filename: missing/blank becomes `Episode {n}` and the sanitised
 * result is trimmed to `TITLE_MAX_LENGTH` characters (contracts §Import contract).
 */
export function episodeTitle(title: string | null | undefined, episodeNumber: number): string {
  const cleaned = sanitizeSegment(title ?? '')
    .slice(0, TITLE_MAX_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : `Episode ${episodeNumber}`;
}

export interface TargetPathInput {
  readonly libraryRoot: string;
  readonly seriesTitleRomaji: string;
  readonly season: number;
  readonly episodeNumber: number;
  readonly title?: string | null;
  readonly extension: string;
}

/** Full target path for one episode; `.` root yields a relative path (used by the planner default). */
export function buildTargetPath(input: TargetPathInput): string {
  const root = input.libraryRoot.trim().length > 0 ? input.libraryRoot : '.';
  const series = sanitizeSegment(input.seriesTitleRomaji) || 'Unknown Series';
  const title = episodeTitle(input.title, input.episodeNumber);
  const extension = normalizeExtension(input.extension);
  const fileName = `${series} - S${pad2(input.season)}E${pad2(input.episodeNumber)} - ${title}.${extension}`;

  return path.join(root, series, fileName);
}
