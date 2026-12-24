/**
 * Pack row helpers of the rules preview (T14.1, T18.2, T22.2).
 *
 * A pack names the one file it would fetch for the previewed episode, from the release page's file
 * list. That page is **decoration**, never evidence: it feeds these helpers and never
 * `parseRelease`, so a file name can never move a subtitle class or a verdict.
 */
import type { ReleaseDescription } from '@ravileal/anideck-indexers';
import type { Release } from '../db/types.js';

/** The release page the row opens; the stored `guid` and nothing else (never invented). */
export const releaseUrl = (release: Release): string | null => {
  const url = release.guid.trim();
  return url === '' ? null : url;
};

/** Optional matching context shared by the episode-file matcher and its pack-page caller. */
export interface FileEpisodeMatchOptions {
  /**
   * Approach 2: an unlabeled whole-series batch has no season of its own; when the file list
   * carries at most ONE distinct `Sxx` label, that label is not treated as a foreign season.
   * Callers must derive this only from an explicitly unlabeled batch + the single-label file
   * guard; the default stays strict per-season matching.
   */
  readonly seasonAgnostic?: boolean;
}

/** Basename of a torrent/page path: a folder name may never name an episode. */
const fileBasename = (name: string): string =>
  name.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';

/**
 * Distinct `Sxx` season labels named by the basenames of a file list. Used as the guard for an
 * unlabeled batch: a list carrying two different seasons stays strict (S01 file never covers S2).
 */
export const distinctSeasonLabels = (names: readonly string[]): number[] => {
  const labels = new Set<number>();
  for (const name of names) {
    for (const match of fileBasename(name).matchAll(/\bS(\d+)E\d+/gi)) {
      const season = Number(match[1]);
      if (Number.isInteger(season)) labels.add(season);
    }
  }
  return [...labels].sort((left, right) => left - right);
};

/**
 * `true` when `name` (one file inside the torrent) names `episode`: `S01E03`, `E03` or ` - 03 `.
 *
 * Only markers, never a bare `03`: a pack's page lists `03` inside `1080p` or a CRC too often, and
 * the contract is explicit that a wrong file is worse than no file. An `SxxEyy` label is checked
 * against `season` when one is given, unless the explicit `seasonAgnostic` flag was earned by an
 * unlabeled whole-series batch whose file list carries at most one season label.
 */
export const fileNamesEpisode = (
  name: string,
  episode: number,
  season?: number | null,
  options?: FileEpisodeMatchOptions,
): boolean => {
  const seasonEpisode = new RegExp(`\\bS(\\d+)E0*${episode}(?![0-9])`, 'i').exec(name);
  if (seasonEpisode !== null) {
    if (season === undefined || season === null || options?.seasonAgnostic === true) return true;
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
  options?: { readonly unlabeledBatch?: boolean },
): string | null => {
  if (page === null || page === undefined) return null;
  const seasonAgnostic =
    options?.unlabeledBatch === true && distinctSeasonLabels(page.files).length <= 1;
  const matches = [
    ...new Set(
      page.files.filter((name) => fileNamesEpisode(name, episode, season, { seasonAgnostic })),
    ),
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
