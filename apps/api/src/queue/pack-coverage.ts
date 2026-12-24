/**
 * Coverage of a pack's real file list against the episodes a queue row asked for
 * (plan `2026-12-22-pack-coverage-fallback`, task 2 — the "DBZ fix").
 *
 * Pure classification, no I/O: the api already reads the torrent's real file list through
 * `TransmissionClient.listFiles`; this module only decides which requested episodes that list
 * serves. Matching goes through `fileNamesEpisode` on the basename, the same shared rule the
 * wanted recomputation and the pack preview use, so no surface can disagree about which file an
 * episode names. Two files for one episode are ambiguous UNLESS their basenames are identical
 * except for a trailing `vN` version marker — then the highest `vN` (un-suffixed counts as v1)
 * is the single cover; any other multi-file episode is ambiguous. A duplicate never counts as
 * coverage for a different episode: each target episode is classified from its own matches only.
 *
 * Approach 2: an explicitly unlabeled whole-series batch (`options.unlabeledBatch`) with at most
 * one distinct `Sxx` label in its real file list is not judged as a foreign season — the label is
 * accepted for the row's season. Explicitly labeled releases and mixed-season file lists stay strict.
 */
import { distinctSeasonLabels, fileNamesEpisode } from '../scoring/scoring.preview.pack.js';
import type { EpisodeFileTarget } from './transmission.wanted.js';
import { torrentBasename } from './transmission.wanted.js';
import type { TorrentFile } from './transmission.port.js';

/**
 * What a pack's file list serves: `covered` and `missing` are episode numbers, disjoint;
 * `ambiguous` carries every episode with an unresolvable duplicate — `indices` are the torrent
 * file indices of the candidates and `chosen` stays `null` (a resolved duplicate is `covered`,
 * never ambiguous).
 */
export interface CoverageVerdict {
  covered: number[];
  missing: number[];
  ambiguous: Array<{
    season: number;
    episode: number;
    indices: number[];
    chosen: number | null;
  }>;
}

/** What the file list says about one target episode. */
type EpisodeCoverage =
  { kind: 'covered' } | { kind: 'missing' } | { kind: 'ambiguous'; indices: number[] };

/** The three buckets `classifyCoverage` fills while it walks the targets. */
interface VerdictBuckets {
  covered: Set<number>;
  missing: Set<number>;
  ambiguous: CoverageVerdict['ambiguous'];
  seenAmbiguous: Set<string>;
}

/** Splits a basename at the last dot into stem + extension (no dot → extension `''`). */
const splitExtension = (basename: string): { stem: string; ext: string } => {
  const dot = basename.lastIndexOf('.');
  return dot < 0
    ? { stem: basename, ext: '' }
    : { stem: basename.slice(0, dot), ext: basename.slice(dot) };
};

/** The trailing `vN` version marker of a stem; the un-suffixed stem counts as v1. */
const versionOfStem = (stem: string): { core: string; version: number } => {
  const match = /^(.*)v(\d+)$/i.exec(stem);
  if (match === null) return { core: stem, version: 1 };
  return { core: match[1] ?? stem, version: Number(match[2] ?? '1') };
};

/**
 * The version rule over every candidate of one episode: the single candidate index when all
 * basenames equal one basename except for a trailing `vN` (same extension, same core, and a
 * unique highest version — un-suffixed counts as v1); `null` for any other multi-file set
 * (distinct duplicates, version ties, mixed extensions).
 */
const resolveVersionedCandidates = (candidates: readonly TorrentFile[]): number | null => {
  const parsed = candidates.map((file) => {
    const { stem, ext } = splitExtension(torrentBasename(file.name));
    const { core, version } = versionOfStem(stem);
    return { index: file.index, ext, core, version };
  });
  const [first] = parsed;
  if (first === undefined) return null;
  for (const entry of parsed) {
    if (entry.ext !== first.ext || entry.core !== first.core) return null;
  }
  const highest = Math.max(...parsed.map((entry) => entry.version));
  const winners = parsed.filter((entry) => entry.version === highest);
  return winners.length === 1 ? (winners[0]?.index ?? null) : null;
};

/** Classifies the files naming one target episode: 0 → missing, 1 → covered, ≥2 → version rule. */
const classifyEpisode = (
  files: readonly TorrentFile[],
  season: number,
  episode: number,
  seasonAgnostic: boolean,
): EpisodeCoverage => {
  const candidates = files.filter((file) =>
    fileNamesEpisode(torrentBasename(file.name), episode, season, { seasonAgnostic }),
  );
  if (candidates.length === 0) return { kind: 'missing' };
  if (candidates.length > 1 && resolveVersionedCandidates(candidates) === null) {
    return { kind: 'ambiguous', indices: candidates.map((file) => file.index) };
  }
  return { kind: 'covered' };
};

/** Files one episode into the buckets; an (season, episode) pair is only recorded once. */
const recordEpisode = (
  files: readonly TorrentFile[],
  season: number,
  episode: number,
  buckets: VerdictBuckets,
  seasonAgnostic: boolean,
): void => {
  const coverage = classifyEpisode(files, season, episode, seasonAgnostic);
  if (coverage.kind === 'covered') {
    buckets.covered.add(episode);
    return;
  }
  if (coverage.kind === 'missing') {
    buckets.missing.add(episode);
    return;
  }
  const key = `${season}:${episode}`;
  if (buckets.seenAmbiguous.has(key)) return;
  buckets.seenAmbiguous.add(key);
  buckets.ambiguous.push({ season, episode, indices: coverage.indices, chosen: null });
};

/**
 * Classifies the real file list against the requested episodes. `covered`/`missing` come out
 * ascending; `ambiguous` by (season, episode), so the verdict — and the reason derived from it —
 * never depends on the order the targets were given.
 */
export interface CoverageOptions {
  /**
   * True only when the row's release is an explicitly unlabeled whole-series batch
   * (`isUnlabeledBatch`). The single-label guard is enforced here from the real file list:
   * relaxation applies only when the list carries at most ONE distinct `Sxx` label.
   */
  readonly unlabeledBatch?: boolean;
}

export const classifyCoverage = (
  files: readonly TorrentFile[],
  targets: readonly EpisodeFileTarget[],
  options?: CoverageOptions,
): CoverageVerdict => {
  const seasonAgnostic =
    options?.unlabeledBatch === true &&
    distinctSeasonLabels(files.map((file) => torrentBasename(file.name))).length <= 1;
  const buckets: VerdictBuckets = {
    covered: new Set(),
    missing: new Set(),
    ambiguous: [],
    seenAmbiguous: new Set(),
  };
  for (const target of targets) {
    for (const episode of target.episodes) {
      recordEpisode(files, target.season, episode, buckets, seasonAgnostic);
    }
  }
  buckets.ambiguous.sort(
    (left, right) => left.season - right.season || left.episode - right.episode,
  );
  return {
    covered: [...buckets.covered].sort((left, right) => left - right),
    missing: [...buckets.missing].sort((left, right) => left - right),
    ambiguous: buckets.ambiguous,
  };
};

/**
 * The legible `failed` reason a coverage verdict earns: the lowest missing episode first, then
 * the ambiguous one; `null` when the pack serves every requested episode.
 */
export const coverageReason = (v: CoverageVerdict): string | null => {
  const [firstMissing] = v.missing;
  if (firstMissing !== undefined) return `pack_missing_episode:${firstMissing}`;
  const [firstAmbiguous] = v.ambiguous;
  if (firstAmbiguous !== undefined) return `pack_ambiguous_episode:${firstAmbiguous.episode}`;
  return null;
};
