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
 *
 * One pool, not two: a season pack competes on points with an episode-specific release instead of
 * being held back as a fallback (the pack rule is gone, T16.0).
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

/** `true` when this release can produce the single episode `episode`, whatever its verdict. */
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
 * Every release that could serve ONE episode, in the order the grab would try them: one pool, one
 * comparator.
 *
 * There is no pack rule any more (the user's call, T16.0): a season pack is not demoted for being a
 * pack, so a PT-BR multi pack outranks an English single-episode release whenever its points are
 * higher. Do not restore the `episodeSpecific`/`packs` split — the scorer's own table is the only
 * thing that orders rows.
 */
export const rankReleasesForEpisode = (
  releases: readonly SelectableRelease[],
  episode: number,
): SelectableRelease[] =>
  releases.filter((release) => coversEpisode(release, episode)).sort(compareReleases);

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

/**
 * Episode numbers the release names, in the order the title lists them; `parsed` is opaque JSON,
 * so read it defensively. An empty list means "unnumbered": a pack that names nothing covers the
 * whole season, and a single-episode release that names nothing covers nothing.
 *
 * Exported because the bulk download records the episode list of a pack claim on the queue row,
 * and it must be the list the release itself carries, not a second reading of `parsed`.
 */
export const episodesNamedBy = (release: SelectableRelease): number[] => {
  const named = asParsed(release.parsed).episodes;
  return Array.isArray(named)
    ? named.filter((entry): entry is number => typeof entry === 'number')
    : [];
};

/**
 * `true` when a parse can produce `episode`: it names it, or it is a pack/batch that names no
 * episode at all — a whole-season pack covers every episode of its season (T9.19). An unnumbered
 * release that is not a pack (a movie) still answers `false`.
 *
 * This is the one pool predicate (T18.6): the feed's read filter, the refresh's walk and persisted
 * set, the preview's candidate pool and the download pick all ask this question, so it has to be
 * answerable for a stored `Release` row and for a row the refresh just parsed. `parsed` is opaque
 * JSON, so it is read defensively here instead of cast to the parser's type.
 */
export const parsedProvidesEpisode = (parsed: unknown, episode: number): boolean => {
  const shape = asParsed(parsed);
  const named = Array.isArray(shape.episodes)
    ? shape.episodes.filter((entry): entry is number => typeof entry === 'number')
    : [];
  if (named.includes(episode)) return true;
  return named.length === 0 && (shape.isSeasonPack === true || shape.isBatch === true);
};

/**
 * `true` when the release can produce `episode`; the release-shaped view of
 * {@link parsedProvidesEpisode}.
 *
 * Exported because the second level's candidate pool is exactly this question **without** the
 * verdict (`coversEpisode` adds it): a page can promote an `unsure` row into `accepted`, so the walk
 * must be allowed to read it (T17.2).
 */
export const providesEpisode = (release: SelectableRelease, episode: number): boolean =>
  parsedProvidesEpisode(release.parsed, episode);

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
