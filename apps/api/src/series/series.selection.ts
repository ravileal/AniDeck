import type { ReleaseVerdict } from '../db/types.js';

/**
 * The one selection rule of automatic download (task T9.18), shared with the rules preview
 * (T14.2).
 *
 * Both paths that choose a release — the `POST /series/:id/download-all` button and the automatic
 * download triggered by `POST /series` — call these functions, so the server can never disagree
 * with itself about which row an episode deserves. The scoring preview calls them too, with the
 * candidate profile's scores, so "what the rules would grab" is answered by the same comparator
 * instead of a second copy of the rule.
 *
 * Deliberately no clock and no I/O: `releases` is whatever the caller already persisted.
 *
 * The verdict is the scorer's alone: the PT-BR preference is a score signal (T13.2), so an
 * English-only release is `accepted` and selection may take it, just behind a PT-BR one of the
 * same episode.
 */

/**
 * The facts this rule reads from a release. `ReleaseDto` and the preview's re-scored row both
 * satisfy it, which is what keeps one comparator serving the grab and the preview.
 */
export interface SelectableRelease {
  id: number;
  verdict: ReleaseVerdict;
  score: number;
  seeders: number;
  fetchedAt: string;
  /** The stored/re-parsed `parsed` JSON; read defensively, never trusted as typed. */
  parsed: unknown;
}

interface ParsedShape {
  readonly episodes?: unknown;
  readonly isSeasonPack?: unknown;
  readonly isBatch?: unknown;
}

const asParsed = (parsed: unknown): ParsedShape =>
  typeof parsed === 'object' && parsed !== null ? (parsed as ParsedShape) : {};

/** `true` when this release can produce the single episode `episode`. */
export const coversEpisode = (release: SelectableRelease, episode: number): boolean => {
  if (release.verdict !== 'accepted') return false;
  return providesEpisode(release, episode);
};

/**
 * Approved releases only, ranked score desc, seeders desc, fetchedAt desc, id desc.
 *
 * `fetchedAt` is the tiebreak rather than the feed's `publishedAt`: the latter exists only on the
 * raw indexer item and is never persisted, so the refresh that first stored the row is the honest
 * "newest" answer `releases` can give.
 */
export const compareReleases = (left: SelectableRelease, right: SelectableRelease): number =>
  right.score - left.score ||
  right.seeders - left.seeders ||
  right.fetchedAt.localeCompare(left.fetchedAt) ||
  right.id - left.id;

/**
 * The two pools the rule reads for one episode: episode-specific releases first, packs as the
 * fallback (T9.19). One place, so the grab's pool and the screen's try-order cannot drift.
 */
const poolsForEpisode = (
  releases: readonly SelectableRelease[],
  episode: number,
): { episodeSpecific: SelectableRelease[]; packs: SelectableRelease[] } => {
  const candidates = releases.filter((release) => coversEpisode(release, episode));
  return {
    episodeSpecific: candidates.filter((release) => !isPackRelease(release)),
    packs: candidates.filter((release) => isPackRelease(release)),
  };
};

/**
 * Every release that could serve ONE episode, in the order the grab would try them: an
 * episode-specific release always outranks a pack, and inside each pool the comparator above
 * decides. A season pack is the fallback (T9.19) — it never displaces an episode-specific match.
 */
export const rankReleasesForEpisode = (
  releases: readonly SelectableRelease[],
  episode: number,
): SelectableRelease[] => {
  const { episodeSpecific, packs } = poolsForEpisode(releases, episode);
  const pool = episodeSpecific.length > 0 ? episodeSpecific : packs;
  return [...pool].sort(compareReleases);
};

/**
 * The same order, unpicked: the pool the grab would use **and**, after it, the pack fallback it
 * would fall through to. `rankReleasesForEpisode` answers "what will be grabbed"; a screen asks
 * "what else could be" — same rule, same comparator, one list (T15.2).
 */
export const rankTryOrderForEpisode = (
  releases: readonly SelectableRelease[],
  episode: number,
): SelectableRelease[] => {
  const { episodeSpecific, packs } = poolsForEpisode(releases, episode);
  const first = episodeSpecific.length > 0 ? episodeSpecific : packs;
  const rest = episodeSpecific.length > 0 ? packs : [];
  return [...first].sort(compareReleases).concat([...rest].sort(compareReleases));
};

/** The best release for ONE episode, or `null` when nothing approved covers it. */
export const selectBestReleaseForEpisode = (
  releases: readonly SelectableRelease[],
  episode: number,
): SelectableRelease | null => rankReleasesForEpisode(releases, episode)[0] ?? null;

/** A release that carries more than one episode (season pack or batch). */
export const isPackRelease = (release: SelectableRelease): boolean => {
  const parsed = asParsed(release.parsed);
  return parsed.isSeasonPack === true || parsed.isBatch === true;
};

/** Episode numbers the release names; `parsed` is opaque JSON, so read it defensively. */
const namedEpisodes = (release: SelectableRelease): number[] => {
  const named = asParsed(release.parsed).episodes;
  return Array.isArray(named)
    ? named.filter((entry): entry is number => typeof entry === 'number')
    : [];
};

/**
 * `true` when the release can produce `episode`: it names it, or it is a pack/batch that names no
 * episode at all — a whole-season pack covers every episode of its season (T9.19). An unnumbered
 * release that is not a pack (a movie) still answers `false`.
 */
const providesEpisode = (release: SelectableRelease, episode: number): boolean => {
  const named = namedEpisodes(release);
  if (named.includes(episode)) return true;
  return named.length === 0 && isPackRelease(release);
};

/**
 * The episode the automatic download would act on next: the lowest one without a file (T14.2).
 *
 * `null` when every episode of the season already has a file, so the caller decides the fallback.
 * Nothing here reads `status`, because a queued download is not a file yet.
 */
export const firstEpisodeWithoutFile = (
  episodes: readonly { number: number; hasFile: boolean }[],
): number | null => {
  let lowest: number | null = null;
  for (const episode of episodes) {
    if (episode.hasFile) continue;
    if (lowest === null || episode.number < lowest) lowest = episode.number;
  }
  return lowest;
};
