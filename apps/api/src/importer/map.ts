/**
 * Torrent file list -> episode plan.
 *
 * The filename rules are the indexer parser's rules (`packages/indexers/src/parse.ts`), reused
 * rather than re-implemented so the importer and the release scorer can never disagree about
 * `S01E03`, ` - 03`, `01v2` or `01-03`.
 *
 * The planner is pure and total: every input file ends up either in `episodes` or in `unmatched`,
 * and suspicious-but-unusable input ends up in `warnings`. Nothing touches the filesystem.
 */

import path from 'node:path';
import { parseRelease } from '@ravileal/anime-tracker-indexers';
import { buildTargetPath, normalizeExtension } from './naming.js';

/** Extensions the importer is allowed to place (plan §7 / task T6.1). */
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  '.mkv',
  '.mp4',
  '.avi',
  '.m4v',
  '.webm',
]);

/**
 * A file at least this large is treated as the "real" content that makes smaller siblings samples.
 * The check is relative on purpose: a test/season pack made of tiny files is still importable,
 * while a 3 MB extra next to a 1 GB episode is a sample.
 */
export const SAMPLE_MIN_BYTES = 15 * 1024 * 1024;

const SAMPLE_NAME_RE = /(?:^|[^a-z0-9])sample(?:[^a-z0-9]|$)/i;

export interface ImportFile {
  readonly path: string;
  readonly size: number;
}

export interface PlanImportInput {
  readonly files: readonly ImportFile[];
  readonly seriesTitleRomaji: string;
  readonly season?: number;
  readonly episodeTitles?: Readonly<Record<number, string>>;
  /** Episode numbers parsed from the release title, used when the filenames carry none. */
  readonly parsedEpisodes?: readonly number[];
  readonly isSeasonPack: boolean;
  /**
   * Target root. Not part of the frozen T6.1 input shape, but the planner cannot build an absolute
   * `targetPath` without it; omitted means `.` and therefore a relative `targetPath`.
   */
  readonly libraryRoot?: string;
  /**
   * In-place mode (`ANIME_INPLACE=1`): the files were downloaded straight into the library, so
   * `targetPath` is the source path itself — nothing is renamed and no season folder is invented.
   */
  readonly keepSourceName?: boolean;
}

export interface PlannedEpisode {
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly episodeNumber: number;
  readonly title: string;
}

export type UnmatchedReason = 'not_video' | 'sample' | 'no_episode' | 'duplicate_episode';

export interface UnmatchedFile {
  readonly path: string;
  readonly reason: UnmatchedReason;
}

export interface ImportPlan {
  readonly seriesTitleRomaji: string;
  readonly season: number;
  readonly episodes: PlannedEpisode[];
  readonly unmatched: UnmatchedFile[];
  readonly warnings: string[];
}

export function isVideoFile(filePath: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isSampleName(filePath: string): boolean {
  return SAMPLE_NAME_RE.test(path.basename(filePath));
}

function positiveEpisodes(episodes: readonly number[] | undefined): number[] {
  if (episodes === undefined) return [];
  return episodes.filter((episode) => Number.isInteger(episode) && episode > 0);
}

interface ParsedFile {
  readonly file: ImportFile;
  readonly episodes: number[];
  readonly season: number | null;
}

/**
 * Map episode numbers from the release parser onto files whose names carry no number. Only applied
 * when the counts line up (or one file and one parsed episode); a mismatch is reported, never
 * guessed.
 */
function fallbackEpisodes(
  candidates: readonly ParsedFile[],
  parsedEpisodes: readonly number[],
  isSeasonPack: boolean,
): ReadonlyMap<string, number> {
  const fallback = new Map<string, number>();
  if (parsedEpisodes.length === 0) return fallback;

  const pending = candidates.filter((candidate) => candidate.episodes.length === 0);
  if (pending.length === 0) return fallback;

  if (pending.length === parsedEpisodes.length) {
    pending.forEach((candidate, index) => {
      fallback.set(candidate.file.path, parsedEpisodes[index]!);
    });
    return fallback;
  }

  if (isSeasonPack && candidates.length === parsedEpisodes.length) {
    candidates.forEach((candidate, index) => {
      if (candidate.episodes.length === 0) {
        fallback.set(candidate.file.path, parsedEpisodes[index]!);
      }
    });
  }

  return fallback;
}

function formatEpisodes(episodes: readonly number[]): string {
  if (episodes.length === 0) return 'none';
  if (episodes.length === 1) return String(episodes[0]);
  return `${episodes[0]}-${episodes[episodes.length - 1]}`;
}

/**
 * Build the plan. `isSeasonPack` only affects the parsed-episode fallback; explicit filename
 * numbers always win.
 */
export function planImport(input: PlanImportInput): ImportPlan {
  const warnings: string[] = [];
  const unmatched: UnmatchedFile[] = [];
  const episodes: PlannedEpisode[] = [];
  const seenEpisodes = new Set<string>();

  const files = [...input.files].sort((left, right) => left.path.localeCompare(right.path));
  const videoFiles = files.filter((file) => isVideoFile(file.path));

  // A `sample` token is conclusive. The size rule only fires when a genuinely large sibling exists,
  // so a pack of small fixture files is not mistaken for an all-sample torrent.
  const namedSamples = new Set(
    videoFiles.filter((file) => isSampleName(file.path)).map((file) => file.path),
  );
  const remainingVideos = videoFiles.filter((file) => !namedSamples.has(file.path));
  const hasLargeSibling = remainingVideos.some((file) => file.size >= SAMPLE_MIN_BYTES);
  const samplePaths = new Set(namedSamples);
  if (hasLargeSibling) {
    for (const file of remainingVideos) {
      if (file.size < SAMPLE_MIN_BYTES) samplePaths.add(file.path);
    }
  }

  const candidates: ParsedFile[] = [];
  for (const file of files) {
    if (!isVideoFile(file.path)) {
      unmatched.push({ path: file.path, reason: 'not_video' });
      continue;
    }
    if (samplePaths.has(file.path)) {
      unmatched.push({ path: file.path, reason: 'sample' });
      warnings.push(`ignored sample file: ${file.path}`);
      continue;
    }

    const parsed = parseRelease(path.basename(file.path));
    candidates.push({ file, episodes: positiveEpisodes(parsed.episodes), season: parsed.season });
  }

  const parsedEpisodes = positiveEpisodes(input.parsedEpisodes);
  const fallback = fallbackEpisodes(candidates, parsedEpisodes, input.isSeasonPack);

  const fallbackSeason =
    input.season ?? candidates.find((candidate) => candidate.season !== null)?.season ?? 1;

  for (const candidate of candidates) {
    const numbers =
      candidate.episodes.length > 0
        ? candidate.episodes
        : fallback.has(candidate.file.path)
          ? [fallback.get(candidate.file.path)!]
          : [];
    const episodeNumber = numbers[0];

    if (episodeNumber === undefined) {
      unmatched.push({ path: candidate.file.path, reason: 'no_episode' });
      warnings.push(`could not determine an episode number for: ${candidate.file.path}`);
      continue;
    }

    if (numbers.length > 1) {
      warnings.push(
        `${candidate.file.path} covers episodes ${formatEpisodes(numbers)}; mapped to episode ${episodeNumber}`,
      );
    }

    const season = input.season ?? candidate.season ?? fallbackSeason;
    const episodeKey = `S${season}E${episodeNumber}`;
    if (seenEpisodes.has(episodeKey)) {
      unmatched.push({ path: candidate.file.path, reason: 'duplicate_episode' });
      warnings.push(
        `${candidate.file.path} maps to ${episodeKey}, already planned from another file`,
      );
      continue;
    }
    seenEpisodes.add(episodeKey);

    const title = input.episodeTitles?.[episodeNumber] ?? `Episode ${episodeNumber}`;
    const extension = normalizeExtension(path.extname(candidate.file.path));
    episodes.push({
      sourcePath: candidate.file.path,
      targetPath:
        input.keepSourceName === true
          ? candidate.file.path
          : buildTargetPath({
              libraryRoot: input.libraryRoot ?? '.',
              seriesTitleRomaji: input.seriesTitleRomaji,
              season,
              episodeNumber,
              title,
              extension,
            }),
      episodeNumber,
      title,
    });
  }

  return {
    seriesTitleRomaji: input.seriesTitleRomaji,
    season: fallbackSeason,
    episodes,
    unmatched,
    warnings,
  };
}
