import type { ReleaseDto } from '../releases/releases.dto.js';

/**
 * The one selection rule of automatic download (task T9.18).
 *
 * Both paths that choose a release — the `POST /series/:id/download-all` button and the automatic
 * download triggered by `POST /series` — call these functions, so the server can never disagree
 * with itself about which row an episode deserves.
 *
 * Deliberately no clock and no I/O: `releases` is whatever the caller already persisted.
 *
 * The verdict is the scorer's alone: the PT-BR preference is a score signal (T13.2), so an
 * English-only release is `accepted` and selection may take it, just behind a PT-BR one of the
 * same episode.
 */

/** `true` when this release can produce the single episode `episode`. */
export const coversEpisode = (release: ReleaseDto, episode: number): boolean => {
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
export const compareReleases = (left: ReleaseDto, right: ReleaseDto): number =>
  right.score - left.score ||
  right.seeders - left.seeders ||
  right.fetchedAt.localeCompare(left.fetchedAt) ||
  right.id - left.id;

/**
 * The best release for ONE episode. Episode-specific releases win; a pack is the fallback, either
 * because it names that episode or because it is a whole-season pack with no numbering (T9.19).
 */
export const selectBestReleaseForEpisode = (
  releases: readonly ReleaseDto[],
  episode: number,
): ReleaseDto | null => {
  const candidates = releases.filter((release) => coversEpisode(release, episode));
  if (candidates.length === 0) return null;

  const episodeSpecific = candidates.filter((release) => !isPack(release));
  const pool = episodeSpecific.length > 0 ? episodeSpecific : candidates;
  return [...pool].sort(compareReleases)[0] ?? null;
};

/** A release that carries more than one episode (season pack or batch). */
const isPack = (release: ReleaseDto): boolean =>
  release.parsed.isSeasonPack === true || release.parsed.isBatch === true;

/** Episode numbers the release names; `parsed` is opaque JSON, so read it defensively. */
const namedEpisodes = (release: ReleaseDto): number[] => {
  const named = release.parsed.episodes;
  return Array.isArray(named)
    ? named.filter((entry): entry is number => typeof entry === 'number')
    : [];
};

/**
 * `true` when the release can produce `episode`: it names it, or it is a pack/batch that names no
 * episode at all — a whole-season pack covers every episode of its season (T9.19). An unnumbered
 * release that is not a pack (a movie) still answers `false`.
 */
const providesEpisode = (release: ReleaseDto, episode: number): boolean => {
  const named = namedEpisodes(release);
  if (named.includes(episode)) return true;
  return named.length === 0 && isPack(release);
};
