import { needsDescription, parseRelease, scoreWithContext } from '@ravileal/anime-tracker-indexers';
import type {
  IndexerId,
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ScoredRelease,
  SeriesScoreProfile,
  ScoringValueSets,
} from '@ravileal/anime-tracker-indexers';
import type { EpisodeRepository } from '../db/ports.js';
import type { Release, Series } from '../db/types.js';
import { canReadDescription } from '../releases/release-descriptions.service.js';
import type { DescriptionCandidate } from '../releases/release-descriptions.service.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { isEpisodicFormat } from '../series/series.format.js';
import type { ScoringPreviewDto, ScoringPreviewRow } from '../series/series.scoring.dto.js';
import {
  compareReleases,
  firstEpisodeWithoutFile,
  isPackRelease,
  rankReleasesForEpisode,
} from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';

/**
 * The 20-row rules preview shared by both routes (tasks T11.2, T14.2, T15.2).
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

/** Cap on the rows the screen shows; `approvedCount` still counts the whole approved pool. */
const MAX_PREVIEW_ROWS = 20;

/** The scorer context (`season`/`episode`) of a preview. `episode: null` means "no episode". */
export interface PreviewContext {
  season?: number;
  episode?: number | null;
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
 * The facts the one selection rule reads, built from a re-parsed row: `series.selection.ts` is the
 * grab's comparator, so the preview hands it the same shape the download does.
 */
const selectableOf = (release: Release, parsed: ParsedRelease): SelectableRelease => ({
  id: release.id,
  verdict: release.verdict,
  score: release.score,
  seeders: release.seeders,
  fetchedAt: release.fetchedAt,
  parsed,
});

/**
 * Re-parse and re-score every stored row with `candidate`. One pass per preview: the ranking and
 * the counters read the same numbers, so a rule cannot look different in two blocks.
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
      // `null` must not reach the scorer: it only checks `undefined`, and a null episode would
      // penalise every row as a mismatch instead of scoring without episode context (a film).
      episode: context.episode ?? undefined,
    });
    return { release, parsed, scored };
  });

/** The release page the row opens; the stored `guid` and nothing else (never invented). */
export const releaseUrl = (release: Release): string | null => {
  const url = release.guid.trim();
  return url === '' ? null : url;
};

/**
 * `true` when `name` (one file inside the torrent) names `episode`: `S01E03`, `E03` or ` - 03 `.
 *
 * Only markers, never a bare `03`: a pack's page lists `03` inside `1080p` or a CRC too often, and
 * the contract is explicit that a wrong file is worse than no file.
 */
export const fileNamesEpisode = (
  name: string,
  episode: number,
  season?: number | null,
): boolean => {
  const seasonEpisode = new RegExp(`\\bS(\\d+)E0*${episode}(?![0-9])`, 'i').exec(name);
  if (seasonEpisode !== null) {
    if (season === undefined || season === null) return true;
    return Number(seasonEpisode[1]) === season;
  }
  if (new RegExp(`(^|[^A-Za-z0-9])E0*${episode}(?![0-9])`, 'i').test(name)) return true;
  return new RegExp(`\\s-\\s0*${episode}(?![0-9])`).test(name);
};

/**
 * The file a pack would fetch for `episode`, read from the release page's file list (T14.1).
 *
 * `null` for a page nobody read, for no match, and for two different files that both name the
 * episode: the preview names a file only when the page names exactly one.
 */
export const packFileForEpisode = (
  page: ReleaseDescription | null | undefined,
  episode: number,
  season?: number | null,
): string | null => {
  if (page === null || page === undefined) return null;
  const matches = [
    ...new Set(page.files.filter((name) => fileNamesEpisode(name, episode, season))),
  ];
  return matches.length === 1 ? (matches[0] ?? null) : null;
};

/** One row of the payload: the approved release, its page and — for a pack — the file it fetches. */
const toRow = (
  entry: RescoredRow,
  selectable: SelectableRelease,
  episode: number | null,
  season: number | undefined,
  descriptions: ReadonlyMap<string, ReleaseDescription>,
): ScoringPreviewRow => {
  const isPack = isPackRelease(selectable);
  return {
    id: entry.release.id,
    title: entry.release.title,
    score: selectable.score,
    seeders: entry.release.seeders,
    url: releaseUrl(entry.release),
    isPack,
    file:
      isPack && episode !== null
        ? packFileForEpisode(descriptions.get(entry.release.guid), episode, season)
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
 * `episode: null` (a film) ranks by score/seeders through the same `compareReleases`, which is what
 * the movie grab does.
 */
export const buildPreview = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  context: PreviewContext = {},
  descriptions: ReadonlyMap<string, ReleaseDescription> = new Map(),
): ScoringPreviewDto => {
  const rescored = rescore(releases, candidate, context, descriptions);
  const episode = context.episode ?? null;

  const approved = rescored.filter((entry) => entry.scored.verdict === 'accepted');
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

  const byId = new Map(rescored.map((entry) => [entry.release.id, entry]));
  const rows: ScoringPreviewRow[] = [];
  for (const entry of ranked.slice(0, MAX_PREVIEW_ROWS)) {
    const row = byId.get(entry.id);
    if (row === undefined) continue;
    rows.push(toRow(row, entry, episode, context.season, descriptions));
  }

  return {
    releaseCount: releases.length,
    approvedCount: ranked.length,
    episode,
    rows,
    describedRows: releases.filter((release) => descriptions.has(release.guid)).length,
    // The page budget is measured by the caller that owns the fetcher (ScoringService); a preview
    // built from pages it already had reports zero network work.
    descriptionFetches: 0,
    descriptionCacheHits: 0,
    descriptionFailures: 0,
    descriptionElapsedMs: 0,
  };
};

/**
 * The pages this preview may need, in one batch: the rows whose criteria the title cannot settle
 * (T14.1) first, then the pack rows (their page names the file for `episode`, T15.2).
 *
 * Order matters: the batch is capped by the caller's budget, and a subtitle read changes a verdict
 * while a pack file only decorates a row — the undecided rows go first. A page already in
 * `release_descriptions` costs no request, so a warm series asks for nothing.
 */
export const previewDescriptionCandidates = (
  releases: readonly Release[],
  values: ScoringValueSets,
  episode: number | null,
): DescriptionCandidate[] => {
  const undecided: DescriptionCandidate[] = [];
  const packs: DescriptionCandidate[] = [];

  for (const release of releases) {
    const candidate: DescriptionCandidate = {
      url: release.guid,
      indexer: release.indexer as DescriptionCandidate['indexer'],
    };
    if (!canReadDescription(candidate)) continue;

    const parsed = parseRelease(release.title, values, release.category);
    if (needsDescription(parsed, values)) {
      undecided.push(candidate);
      continue;
    }
    if (episode !== null && isPackRelease(selectableOf(release, parsed))) packs.push(candidate);
  }

  return [...undecided, ...packs];
};

/** What resolving the previewed episode needs: the series, the stored rows and the episode rows. */
export interface PreviewEpisodeInput {
  series: Series;
  /** The episode the client asked about; `undefined` means "the next one without a file". */
  requestedEpisode: number | undefined;
  releases: readonly Release[];
  episodes: EpisodeRepository;
}

/**
 * The episode the ranking answers (T15.2): the one the caller named, otherwise the episode the
 * automatic download would act on next — the lowest without a file on the same complete list the
 * download walks (`buildEpisodeList`), falling back to 1 when the season is complete.
 *
 * `null` for a format that carries no episodes (`MOVIE`, `MUSIC`, unclassified): there is no
 * episode to choose, and inventing one would preview a decision the download never takes — a film
 * is grabbed as a single release, so the caller ranks it by score/seeders.
 */
export const resolvePreviewEpisode = async (input: PreviewEpisodeInput): Promise<number | null> => {
  const { series, requestedEpisode, releases, episodes } = input;
  if (!isEpisodicFormat(series.format)) return null;
  if (requestedEpisode !== undefined) return requestedEpisode;

  const rows = await episodes.listBySeries(series.id);
  const list = buildEpisodeList(rows, releases, series.episodesTotal, {
    seriesId: series.id,
    monitored: series.monitored,
    season: series.seasonIndex,
  });
  return firstEpisodeWithoutFile(list) ?? 1;
};
