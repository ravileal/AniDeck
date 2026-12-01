/**
 * Pack row helpers of the rules preview (T14.1, T18.2, T22.2).
 *
 * A pack names the one file it would fetch for the previewed episode, from the release page's file
 * list. That page is **decoration**, never evidence: it feeds these helpers and never
 * `parseRelease`, so a file name can never move a subtitle class or a verdict.
 */
import type { ReleaseDescription } from '@ravileal/anime-tracker-indexers';
import type { Release } from '../db/types.js';

/** The release page the row opens; the stored `guid` and nothing else (never invented). */
export const releaseUrl = (release: Release): string | null => {
  const url = release.guid.trim();
  return url === '' ? null : url;
};

/**
 * `true` when `name` (one file inside the torrent) names `episode`: `S01E03`, `E03` or ` - 03 `.
 *
 * Only markers, never a bare `03`: a pack's page lists `03` inside `1080p` or a CRC too often, and
 * the contract is explicit that a wrong file is worse than no file.
 */
export const fileNamesEpisode = (
  name: string,
  episode: number,
  season?: number | null,
): boolean => {
  const seasonEpisode = new RegExp(`\\bS(\\d+)E0*${episode}(?![0-9])`, 'i').exec(name);
  if (seasonEpisode !== null) {
    if (season === undefined || season === null) return true;
    return Number(seasonEpisode[1]) === season;
  }
  if (new RegExp(`(^|[^A-Za-z0-9])E0*${episode}(?![0-9])`, 'i').test(name)) return true;
  return new RegExp(`\\s-\\s0*${episode}(?![0-9])`).test(name);
};

/**
 * The file a pack would fetch for `episode`, read from the release page's file list (T14.1).
 *
 * `null` for a page nobody read, for no match, and for two different files that both name the
 * episode: the preview names a file only when the page names exactly one.
 */
export const packFileForEpisode = (
  page: ReleaseDescription | null | undefined,
  episode: number,
  season?: number | null,
): string | null => {
  if (page === null || page === undefined) return null;
  const matches = [
    ...new Set(page.files.filter((name) => fileNamesEpisode(name, episode, season))),
  ];
  return matches.length === 1 ? (matches[0] ?? null) : null;
};

/**
 * The size in bytes of `file` as the release page states it (T22.2), or `null` when the page was
 * not read, names no such file or lists it without a readable size.
 */
export const packFileSizeFor = (
  page: ReleaseDescription | null | undefined,
  file: string | null | undefined,
): number | null => {
  if (page === null || page === undefined || file === null || file === undefined) return null;
  const size = page.fileSizes?.[file];
  return typeof size === 'number' && Number.isFinite(size) ? size : null;
};
