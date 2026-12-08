import path from 'node:path';
import { parseRelease } from '@ravileal/anime-tracker-indexers';
import { buildTargetPath, normalizeExtension } from './naming.js';
import { rejectNonVideos, samplePathsOf } from './map.samples.js';
import type {
  ImportFile,
  ImportPlan,
  PlanImportInput,
  PlannedEpisode,
  UnmatchedFile,
} from './map.types.js';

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

interface ParsedFile {
  readonly file: ImportFile;
  readonly episodes: number[];
  readonly season: number | null;
}

/** Only positive integers are episode numbers; anything else is "no number", never coerced. */
function positiveEpisodes(episodes: readonly number[] | undefined): number[] {
  if (episodes === undefined) return [];
  return episodes.filter((episode) => Number.isInteger(episode) && episode > 0);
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

/** State one plan accumulates while every candidate is decided, in sorted file order. */
interface PlanState {
  readonly input: PlanImportInput;
  readonly fallback: ReadonlyMap<string, number>;
  readonly requested: ReadonlySet<number>;
  readonly fallbackSeason: number;
  readonly seenEpisodes: Set<string>;
}

/** What one candidate produced: a planned episode, or the reason it was refused. */
interface CandidateOutcome {
  readonly episode?: PlannedEpisode;
  readonly unmatched?: UnmatchedFile;
  readonly warnings: string[];
}

/**
 * The episode numbers this candidate covers: its own name first, the release title as fallback.
 * When the queue item names episodes, this is also the filter — a pack file for an episode nobody
 * asked for must never reach the placement (or the conflict check), whatever its filename says.
 */
const numbersOf = (
  candidate: ParsedFile,
  fallback: ReadonlyMap<string, number>,
  requested: ReadonlySet<number>,
): number[] => {
  const fromTitle = fallback.get(candidate.file.path);
  const numbers =
    candidate.episodes.length > 0 ? candidate.episodes : fromTitle === undefined ? [] : [fromTitle];
  return requested.size === 0 ? numbers : numbers.filter((number) => requested.has(number));
};

/** The target of one planned episode: the source path itself in-place, else Sonarr's naming. */
const targetOf = (
  candidate: ParsedFile,
  input: PlanImportInput,
  season: number,
  episodeNumber: number,
  title: string,
): string => {
  if (input.keepSourceName === true) return candidate.file.path;
  return buildTargetPath({
    libraryRoot: input.libraryRoot ?? '.',
    seriesTitleRomaji: input.seriesTitleRomaji,
    season,
    episodeNumber,
    title,
    extension: normalizeExtension(path.extname(candidate.file.path)),
  });
};

/**
 * Decide one candidate: explicit filename numbers win, the release title's numbers are the
 * fallback, a second file for the same `SxEy` is a duplicate.
 */
function planCandidate(candidate: ParsedFile, state: PlanState): CandidateOutcome {
  const numbers = numbersOf(candidate, state.fallback, state.requested);
  const episodeNumber = numbers[0];

  if (episodeNumber === undefined) {
    return {
      unmatched: { path: candidate.file.path, reason: 'no_episode' },
      warnings: [`could not determine an episode number for: ${candidate.file.path}`],
    };
  }

  const warnings =
    numbers.length > 1
      ? [
          `${candidate.file.path} covers episodes ${formatEpisodes(numbers)}; mapped to episode ${episodeNumber}`,
        ]
      : [];

  const season = state.input.season ?? candidate.season ?? state.fallbackSeason;
  const episodeKey = `S${season}E${episodeNumber}`;
  if (state.seenEpisodes.has(episodeKey)) {
    return {
      unmatched: { path: candidate.file.path, reason: 'duplicate_episode' },
      warnings: [
        ...warnings,
        `${candidate.file.path} maps to ${episodeKey}, already planned from another file`,
      ],
    };
  }
  state.seenEpisodes.add(episodeKey);

  const title = state.input.episodeTitles?.[episodeNumber] ?? `Episode ${episodeNumber}`;
  return {
    episode: {
      sourcePath: candidate.file.path,
      targetPath: targetOf(candidate, state.input, season, episodeNumber, title),
      episodeNumber,
      title,
    },
    warnings,
  };
}

/** Parse every candidate's filename once; the numbers here are what the plan starts from. */
const parsedCandidates = (files: readonly ImportFile[]): ParsedFile[] =>
  files.map((file) => {
    const parsed = parseRelease(path.basename(file.path));
    return { file, episodes: positiveEpisodes(parsed.episodes), season: parsed.season };
  });

/**
 * Build the plan. `isSeasonPack` only affects the parsed-episode fallback; explicit filename
 * numbers always win. `parsedEpisodes` is both that fallback and the set of episodes the caller
 * asked for: when it is non-empty, no file for another episode of the pack enters the plan.
 */
export function planImport(input: PlanImportInput): ImportPlan {
  const warnings: string[] = [];
  const unmatched: UnmatchedFile[] = [];
  const episodes: PlannedEpisode[] = [];

  const files = [...input.files].sort((left, right) => left.path.localeCompare(right.path));
  const samples = samplePathsOf(files);
  const candidates = parsedCandidates(rejectNonVideos(files, samples, unmatched, warnings));

  const parsedEpisodes = positiveEpisodes(input.parsedEpisodes);
  const requested = new Set(parsedEpisodes);
  const fallback = fallbackEpisodes(candidates, parsedEpisodes, input.isSeasonPack);
  const fallbackSeason =
    input.season ?? candidates.find((candidate) => candidate.season !== null)?.season ?? 1;
  const state: PlanState = {
    input,
    fallback,
    requested,
    fallbackSeason,
    seenEpisodes: new Set<string>(),
  };

  // Sibling episodes of a pack are not "unmatched" — they were never part of the request. They
  // are left out entirely, so neither a divergent target nor a write can be triggered by them.
  // A file with no number at all still reaches the planner, which reports it as `no_episode`.
  const selected =
    requested.size === 0
      ? candidates
      : candidates.filter(
          (candidate) =>
            numbersOf(candidate, fallback, requested).length > 0 ||
            (candidate.episodes.length === 0 && !fallback.has(candidate.file.path)),
        );
  for (const candidate of selected) {
    const outcome = planCandidate(candidate, state);
    warnings.push(...outcome.warnings);
    if (outcome.unmatched !== undefined) unmatched.push(outcome.unmatched);
    if (outcome.episode !== undefined) episodes.push(outcome.episode);
  }

  return {
    seriesTitleRomaji: input.seriesTitleRomaji,
    season: fallbackSeason,
    episodes,
    unmatched,
    warnings,
  };
}
