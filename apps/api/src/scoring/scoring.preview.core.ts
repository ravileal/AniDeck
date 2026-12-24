/**
 * The 20-row rules preview shared by both preview routes (tasks T11.2, T14.2, T15.2, T17.2).
 *
 * The stored `releases.parsed` JSON is not trusted as the parse: a profile edit can change the
 * value patterns, so every row is re-parsed with the candidate's `values` before it is scored. That
 * is exactly what the next `refresh=true` would persist, so the preview and the feed agree. Nothing
 * here writes, and the candidate is never stored.
 *
 * Two maps, two roles, never one map (T17.2, requirement 3):
 *
 * - `pages` is **evidence**: a page the second-level walk read because it could change the answer.
 *   It reaches `parseRelease`, and from there the score and the order.
 * - `decoration` is a page read only so a pack row can name the file it would fetch
 *   (`packFileForEpisode`). It never reaches `parseRelease`, so a file name can never move a
 *   subtitle class or a verdict.
 */
import { withFileCoverage } from '@ravileal/anideck-indexers';
import type { ReleaseDescription, SeriesScoreProfile } from '@ravileal/anideck-indexers';
import type { Release } from '../db/types.js';
import {
  compareReleases,
  isPackRelease,
  rankReleasesForEpisode,
} from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import type { ScoringPreviewDto, ScoringPreviewRow } from '../series/series.scoring.dto.js';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';
import { packFileForEpisode, releaseUrl } from './scoring.preview.pack.js';
import { evidenceOf, previewLevelOne, rescore, selectableOf } from './scoring.preview.rows.js';
import type { PreviewContext, RescoredRow } from './scoring.preview.rows.js';

/** Cap on the rows the screen shows; `approvedCount` still counts the whole approved pool. */
const MAX_PREVIEW_ROWS = 20;

/** What one rendered row needs, bundled so the builder stays a single argument. */
interface RowInput {
  entry: RescoredRow;
  selectable: SelectableRelease;
  episode: number | null;
  season: number | undefined;
  pages: ReadonlyMap<string, ReleaseDescription>;
  decoration: ReadonlyMap<string, ReleaseDescription>;
}

/** One row of the payload: the approved release, its page and — for a pack — the file it fetches. */
const toRow = (input: RowInput): ScoringPreviewRow => {
  const { entry, selectable, episode, season, pages, decoration } = input;
  const isPack = isPackRelease(selectable);
  return {
    id: entry.release.id,
    title: entry.release.title,
    score: selectable.score,
    seeders: entry.release.seeders,
    url: releaseUrl(entry.release),
    isPack,
    // The file is decoration, never evidence. An evidence page is reused here because it is the
    // very same page — asking twice for bytes already in hand would be the cost T17.2 removes.
    file:
      isPack && episode !== null
        ? packFileForEpisode(
            decoration.get(entry.release.guid) ?? pages.get(entry.release.guid),
            episode,
            season,
            { unlabeledBatch: isUnlabeledBatch(entry.release.parsed) },
          )
        : null,
    reasons: entry.scored.reasons,
  };
};

/**
 * Re-score every stored release with `candidate` and answer the one ranking the download uses
 * (T15.2).
 *
 * This deliberately supersedes T14.2 requirements 2 and 5: the 20-row table is no longer the
 * context-free list with a separate per-episode block bolted on. There is **one** order here — the
 * comparator `download-all`, the add-time download and the airing scan call
 * (`rankReleasesForEpisode`) — so `rows[0]` *is* the release the grab takes for `episode`. A pack
 * is a candidate like any other in that order: it is not pushed behind the episode-specific rows
 * (T16.0 removed the pack rule), and it still names the file it would fetch. Do not restore a
 * context-free table or a second ranking beside this one.
 *
 * `pages` is the evidence the walk read; `decoration` only names files. `episode: null` (a film)
 * ranks by score/seeders through the same `compareReleases`, which is what the movie grab does.
 */
export const buildPreview = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  context: PreviewContext = {},
  pages: ReadonlyMap<string, ReleaseDescription> = new Map(),
  decoration: ReadonlyMap<string, ReleaseDescription> = new Map(),
): ScoringPreviewDto => {
  const evidence = evidenceOf(candidate, context);
  const rescored = rescore(previewLevelOne(releases, candidate, context), evidence, pages);
  // A page's file list narrows what a pack covers (T18.2), but it is coverage, never a price: the
  // parsed that was scored stays untouched and the row keeps the number the title earned. The
  // decoration page counts too — it is the same page `packFileForEpisode` already names a file from.
  const covered = rescored.map((entry) => {
    const page = decoration.get(entry.release.guid) ?? pages.get(entry.release.guid);
    if (page === undefined) return entry;
    const parsed = withFileCoverage(entry.parsed, page.files);
    return parsed === entry.parsed ? entry : { ...entry, parsed };
  });
  const episode = context.episode ?? null;

  const approved = covered.filter((entry) => entry.scored.verdict === 'accepted');
  const selectable: SelectableRelease[] = approved.map((entry) => ({
    ...selectableOf(entry.release, entry.parsed),
    // The candidate's numbers, not the stored ones: this is the profile being previewed.
    verdict: entry.scored.verdict,
    score: entry.scored.score,
  }));
  const ranked =
    episode === null
      ? [...selectable].sort(compareReleases)
      : rankReleasesForEpisode(selectable, episode);

  const byId = new Map(covered.map((entry) => [entry.release.id, entry]));
  const rows: ScoringPreviewRow[] = [];
  for (const entry of ranked.slice(0, MAX_PREVIEW_ROWS)) {
    const row = byId.get(entry.id);
    if (row === undefined) continue;
    rows.push(
      toRow({ entry: row, selectable: entry, episode, season: context.season, pages, decoration }),
    );
  }

  return {
    releaseCount: releases.length,
    approvedCount: ranked.length,
    episode,
    rows,
    describedRows: releases.filter((release) => pages.has(release.guid)).length,
    // The page budget is measured by the caller that owns the fetcher (ScoringService); a preview
    // built from pages it already had reports zero network work.
    descriptionFetches: 0,
    descriptionCacheHits: 0,
    descriptionFailures: 0,
    descriptionElapsedMs: 0,
  };
};
