/**
 * Pack row helpers of the rules preview (T14.1, T18.2, T22.2): the file a pack names for the
 * previewed episode. The release page is decoration, never evidence — it feeds these helpers and
 * never `parseRelease`, so a file name can never move a subtitle class or a verdict.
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
   * An unlabeled whole-series batch has no season of its own; when the list carries at most ONE
   * `Sxx` label, that label is not a foreign season. The default stays strict per-season matching.
   */
  readonly seasonAgnostic?: boolean;
}

/** Basename of a torrent/page path: a folder name may never name an episode. */
const fileBasename = (name: string): string =>
  name.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';

/** Distinct `Sxx` season labels named by the basenames of a list; two seasons stay strict. */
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

/** Marker regex for `E03`, ` - 03 ` or `.NNN.` (three digits between dots, season-agnostic). */
const episodeMarkerRegex = (episode: number): RegExp => {
  const dot = episode > 0 && episode <= 999 ? `|\\.${String(episode).padStart(3, '0')}\\.` : '';
  return new RegExp(
    `(^|[^A-Za-z0-9])E0*${episode}(?![0-9])|\\s-\\s0*${episode}(?![0-9])${dot}`,
    'i',
  );
};

/**
 * `true` when `name` names `episode`: `S01E03`, `E03`, ` - 03 ` or `.NNN.`. Only markers, never a
 * bare `03` (a page lists `03` inside `1080p` or a CRC too often, and a wrong file is worse than no
 * file). `SxxEyy` is checked against `season` unless `seasonAgnostic` was earned by a batch.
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
  return episodeMarkerRegex(episode).test(name);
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
  const matches = new Set(
    page.files.filter((name) =>
      fileNamesEpisode(fileBasename(name), episode, season, { seasonAgnostic }),
    ),
  );
  return matches.size === 1 ? ([...matches][0] ?? null) : null;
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
