import {
  compareScoredReleases,
  parseRelease,
  scoreRelease,
} from '@ravileal/anime-tracker-indexers';
import type { IndexerId, RawRelease, SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { Release } from '../db/types.js';
import type { ScoringPreviewDto, ScoringPreviewRow } from '../series/series.scoring.dto.js';

/**
 * The 20-row preview shared by both routes (task T11.2).
 *
 * The stored `releases.parsed` JSON is not trusted as the parse: a profile edit can change the
 * value patterns, so every row is re-parsed with the candidate's `values` before it is scored. That
 * is exactly what the next `refresh=true` would persist, so the preview and the feed agree. Nothing
 * here writes, and the candidate is never stored.
 */

/** Cap on the rows the screen shows; the counters still cover every stored row. */
const MAX_PREVIEW_ROWS = 20;

/** The scorer context (`season`/`episode`) of a preview, when the caller knows it. */
export interface PreviewContext {
  season?: number;
  episode?: number;
}

interface ReleaseParsedShape {
  readonly trusted?: unknown;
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

/** Re-score every stored release with `candidate` and build the preview payload. */
export const buildPreview = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  context: PreviewContext = {},
): ScoringPreviewDto => {
  const rescored = releases.map((release) => {
    const parsed = parseRelease(release.title, candidate.values, release.category);
    const scored = scoreRelease(parsed, rawReleaseFromRow(release), candidate, {
      season: context.season,
      episode: context.episode,
    });
    return { release, scored };
  });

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
    releaseCount: releases.length,
    changedScore,
    changedVerdict,
    rows,
  };
};
