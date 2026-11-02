import {
  compareScoredReleases,
  parseRelease,
  scoreWithContext,
} from '@ravileal/anime-tracker-indexers';
import type {
  IndexerId,
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ScoredRelease,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { Release } from '../db/types.js';
import type {
  EpisodePreviewCandidate,
  EpisodePreviewDto,
  ScoringPreviewDto,
  ScoringPreviewRow,
} from '../series/series.scoring.dto.js';
import { isPackRelease, rankReleasesForEpisode } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';

/**
 * The 20-row preview shared by both routes (task T11.2), plus the per-episode preview of the
 * automatic download (T14.2).
 *
 * The stored `releases.parsed` JSON is not trusted as the parse: a profile edit can change the
 * value patterns, so every row is re-parsed with the candidate's `values` before it is scored. That
 * is exactly what the next `refresh=true` would persist, so the preview and the feed agree. Nothing
 * here writes, and the candidate is never stored.
 *
 * `descriptions` carries the release pages the caller already read (T14.1). The preview never
 * fetches on its own: the scoring service resolves the pages first, because a preview must stay a
 * pure function of its arguments like the scorer.
 */

/** Cap on the rows the screen shows; the counters still cover every stored row. */
const MAX_PREVIEW_ROWS = 20;

/** Cap on the candidates the per-episode preview names; `candidateCount` still counts them all. */
const MAX_EPISODE_CANDIDATES = 10;

/** The scorer context (`season`/`episode`) of a preview, when the caller knows it. */
export interface PreviewContext {
  season?: number;
  episode?: number;
}

interface ReleaseParsedShape {
  readonly trusted?: unknown;
}

/** One stored row re-parsed and re-scored with the candidate profile. */
interface RescoredRow {
  release: Release;
  parsed: ParsedRelease;
  scored: ScoredRelease;
}

/** Rebuild the `RawRelease` the scorer needs from a stored row (the trusted flag included). */
export const rawReleaseFromRow = (release: Release): RawRelease => {
  const parsed = release.parsed as ReleaseParsedShape;
  return {
    indexer: release.indexer as IndexerId,
    title: release.title,
    guid: release.guid,
    link: '',
    torrentUrl: null,
    infoHash: release.infoHash,
    size: release.size,
    seeders: release.seeders,
    leechers: null,
    category: release.category,
    trusted: parsed.trusted === true,
    publishedAt: release.publishedAt === null ? null : new Date(release.publishedAt),
    raw: {},
  };
};

/**
 * Re-parse and re-score every stored row with `candidate`. One pass per preview: the table and the
 * per-episode answer read the same numbers, so a rule cannot look different in the two blocks.
 */
const rescore = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  context: PreviewContext,
  descriptions: ReadonlyMap<string, ReleaseDescription>,
): RescoredRow[] =>
  releases.map((release) => {
    const page = descriptions.get(release.guid) ?? null;
    const parsed = parseRelease(release.title, candidate.values, release.category, page);
    const scored = scoreWithContext(parsed, rawReleaseFromRow(release), candidate, {
      season: context.season,
      episode: context.episode,
    });
    return { release, parsed, scored };
  });

/** Build the 20-row table payload from the rows the caller already re-scored. */
const toPreviewDto = (
  rescored: readonly RescoredRow[],
  releaseCount: number,
  describedRows: number,
): ScoringPreviewDto => {
  const changedScore = rescored.filter(
    (entry) => entry.scored.score !== entry.release.score,
  ).length;
  const changedVerdict = rescored.filter(
    (entry) => entry.scored.verdict !== entry.release.verdict,
  ).length;

  const rows: ScoringPreviewRow[] = [...rescored]
    .sort((left, right) => compareScoredReleases(left.scored, right.scored))
    .slice(0, MAX_PREVIEW_ROWS)
    .map((entry) => ({
      id: entry.release.id,
      title: entry.release.title,
      oldScore: entry.release.score,
      newScore: entry.scored.score,
      oldVerdict: entry.release.verdict,
      newVerdict: entry.scored.verdict,
      reasons: entry.scored.reasons,
    }));

  return {
    releaseCount,
    changedScore,
    changedVerdict,
    rows,
    describedRows,
    // The page budget is measured by the caller that owns the fetcher (ScoringService); a preview
    // built from pages it already had reports zero network work.
    descriptionFetches: 0,
    descriptionCacheHits: 0,
    descriptionFailures: 0,
    descriptionElapsedMs: 0,
  };
};

/** Re-score every stored release with `candidate` and build the preview payload. */
export const buildPreview = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  context: PreviewContext = {},
  descriptions: ReadonlyMap<string, ReleaseDescription> = new Map(),
): ScoringPreviewDto =>
  toPreviewDto(
    rescore(releases, candidate, context, descriptions),
    releases.length,
    releases.filter((release) => descriptions.has(release.guid)).length,
  );

/** What the per-episode preview measures and which release it would grab. */
export interface EpisodePreviewOptions extends PreviewContext {
  /** The one episode the automatic download would work on. */
  episode: number;
  descriptions?: ReadonlyMap<string, ReleaseDescription>;
}

/**
 * "Which release would the automatic download grab for this episode?" (T14.2)
 *
 * The rows are re-scored with the episode in context — the same signals a per-episode search uses
 * (episode match, pack penalty, season match) — and then ranked by
 * `rankReleasesForEpisode`, the comparator the grab itself calls. The answer is therefore the
 * preview of a decision, not a second opinion about one.
 *
 * An empty `candidates` list is honest: no approved release covers that episode, which is exactly
 * the `no_release` the download reports.
 */
export const buildEpisodePreview = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  options: EpisodePreviewOptions,
): EpisodePreviewDto => {
  const rescored = rescore(
    releases,
    candidate,
    { season: options.season, episode: options.episode },
    options.descriptions ?? new Map(),
  );

  const byId = new Map(rescored.map((entry) => [entry.release.id, entry]));
  const selectable: SelectableRelease[] = rescored.map((entry) => ({
    id: entry.release.id,
    verdict: entry.scored.verdict,
    score: entry.scored.score,
    seeders: entry.release.seeders,
    fetchedAt: entry.release.fetchedAt,
    // The re-parsed JSON, so a candidate value set that changes what counts as a pack is honoured.
    parsed: entry.parsed,
  }));

  const ranked = rankReleasesForEpisode(selectable, options.episode);
  const selected = ranked[0] ?? null;

  const candidates: EpisodePreviewCandidate[] = [];
  for (const entry of ranked.slice(0, MAX_EPISODE_CANDIDATES)) {
    const row = byId.get(entry.id);
    if (row === undefined) continue;
    candidates.push({
      id: row.release.id,
      title: row.release.title,
      score: row.scored.score,
      verdict: row.scored.verdict,
      seeders: row.release.seeders,
      reasons: row.scored.reasons,
      isPack: isPackRelease(entry),
      selected: selected !== null && entry.id === selected.id,
    });
  }

  const winner = selected === null ? null : byId.get(selected.id);

  return {
    episode: options.episode,
    selectedId: selected?.id ?? null,
    selectedTitle: winner?.release.title ?? null,
    selectedScore: selected?.score ?? null,
    selectedIsPack: selected === null ? false : isPackRelease(selected),
    candidates,
    candidateCount: ranked.length,
  };
};
