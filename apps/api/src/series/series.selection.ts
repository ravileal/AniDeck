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
 * same episode. T26.1 keeps language out of the verdict for the same reason, and only moves the
 * subtitle tier ahead of the points in `compareReleases`: an `eng` row is still grabbable, it just
 * never leads a `multi` one.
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
  /** `null` when the indexer's feed carries no count: unknown, not dead (T23.1). */
  seeders: number | null;
  fetchedAt: string;
  /** The stored/re-parsed `parsed` JSON; read defensively, never trusted as typed. */
  parsed: unknown;
}

interface ParsedShape {
  readonly episodes?: unknown;
  readonly isSeasonPack?: unknown;
  readonly isBatch?: unknown;
  readonly subs?: unknown;
}

const asParsed = (parsed: unknown): ParsedShape =>
  typeof parsed === 'object' && parsed !== null ? (parsed as ParsedShape) : {};

/** Rejected rows sort last, but stay visible: the UI explains verdicts, it does not hide them. */
const VERDICT_RANK: Record<ReleaseVerdict, number> = {
  accepted: 0,
  unsure: 1,
  rejected: 2,
};

/** The subtitle tiers the scorer prices, best first; everything else sits below them (T26.1). */
const SUBS_RANK: Record<string, number> = { ptbr: 3, multi: 2, eng: 1 };

/**
 * How good a release's subtitles are, as a tier instead of points: `ptbr` 3, `multi` 2, `eng` 1,
 * and `unknown`/`raw`/anything else 0.
 *
 * Points alone let a 1080p English release outrank a 720p multi one, which is the opposite of the
 * rule the user stated (Portuguese first, then any translation). The tier is therefore the key the
 * ranking reads before the score; the score itself keeps carrying the points the reader sees, so
 * this function never rewrites a price.
 *
 * `subs` arrives inside the opaque `parsed` JSON, so a missing, null or non-string value is a tier
 * of 0 rather than an exception.
 */
export const subsRank = (subs: unknown): number =>
  typeof subs === 'string' ? (SUBS_RANK[subs.trim().toLowerCase()] ?? 0) : 0;

/** `true` when this release can produce the single episode `episode`, whatever its verdict. */
export const coversEpisode = (release: SelectableRelease, episode: number): boolean => {
  if (release.verdict !== 'accepted') return false;
  return providesEpisode(release, episode);
};

/**
 * The one "nobody can download this" predicate (T23.1): a release the indexer reported with **zero**
 * seeders. `null` is not dead — it is "this feed does not report a count" (TokyoTosho), and the old
 * persist flattened the two into the same `0`. Every path that offers, ranks or grabs a release asks
 * this question here, so the options list, the automatic grab and the level-2 walk cannot disagree.
 */
export const isDeadRelease = (release: { seeders: number | null }): boolean =>
  release.seeders === 0;

/**
 * Approved releases first, then the subtitle tier desc, then score desc, seeders desc, fetchedAt
 * desc, id desc.
 *
 * The tier leads the points on purpose (T26.1): a `ptbr` release always beats a `multi` one, which
 * beats an `eng` one, which beats an `unknown`/raw one, whatever their score says — the user's rule
 * is language first and quality second, and the scorer's points mix both. The score below the tier
 * is untouched, so the number the reader sees still explains the order inside a tier.
 *
 * `fetchedAt` is the tiebreak rather than the feed's `publishedAt`: the latter exists only on the
 * raw indexer item and is never persisted, so the refresh that first stored the row is the honest
 * "newest" answer `releases` can give. A `null` seeder count is unknown, not zero, so it sorts behind
 * any measured count instead of pretending to be dead (T23.1).
 *
 * The verdict group mirrors `KnexReleaseRepository`'s own comparator: every pool the grab ranks is
 * approved already, so the key only decides the order of a mixed list (the movie preview sorts one).
 */
export const compareReleases = (left: SelectableRelease, right: SelectableRelease): number => {
  const bySeeders =
    left.seeders === right.seeders
      ? 0
      : left.seeders === null
        ? 1
        : right.seeders === null
          ? -1
          : right.seeders - left.seeders;
  return (
    VERDICT_RANK[left.verdict] - VERDICT_RANK[right.verdict] ||
    subsRank(asParsed(right.parsed).subs) - subsRank(asParsed(left.parsed).subs) ||
    right.score - left.score ||
    bySeeders ||
    right.fetchedAt.localeCompare(left.fetchedAt) ||
    right.id - left.id
  );
};

/**
 * Every release that could serve ONE episode, in the order the grab would try them: one pool, one
 * comparator.
 *
 * A dead row (zero seeders) is never an option (T23.1): it is filtered here, which is why the grab,
 * the add-time download, the bulk download and the preview all stop taking one without a second
 * predicate anywhere.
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
  releases
    .filter((release) => coversEpisode(release, episode) && !isDeadRelease(release))
    .sort(compareReleases);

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
