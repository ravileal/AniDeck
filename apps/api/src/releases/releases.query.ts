import {
  filterTitleAliases,
  mergeScoreProfile,
  namesSeries,
} from '@ravileal/anime-tracker-indexers';
import type { RawRelease, SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { Series } from '../db/types.js';
import { resolveProfile } from '../scoring/scoring.attributes.js';
import { parsedProvidesEpisode } from '../series/series.selection.js';

/**
 * The decisions a release read makes before it talks to any port: which aliases a series searches
 * and scores with, which stored rows name the series, which rows cover an episode, the effective
 * profile and the feed dedupe (T9.1, T19.1, T18.6).
 *
 * Pure functions only — no repository, no clock, no network — so the refresh, the read path, the
 * scoring previews and the coverage summary all ask the same question and get one answer.
 */

/** The four aliases the pipeline searches with (task T9.1 step 2). */
const MAX_SEARCH_ALIASES = 4;

/**
 * The aliases one series searches **and** scores with, de-duplicated and capped.
 *
 * The scoring previews build their candidate profile from the same list: a row the feed rejected
 * as `title_mismatch` must not come back `accepted` on the rules screen.
 */
export const searchAliases = (
  series: Pick<Series, 'titleRomaji' | 'titleEnglish' | 'synonyms'> & {
    titleNative?: string | null;
  },
): string[] =>
  filterTitleAliases(
    series.titleRomaji,
    series.titleEnglish,
    series.synonyms,
    series.titleNative,
  ).slice(0, MAX_SEARCH_ALIASES);

/**
 * The stored rows a screen may serve: those whose title names the series (T19.1).
 *
 * The identity rule belongs to the scorer (`namesSeries`), and the rows archived before the rule
 * existed never met it — a release can be `accepted` today because it earned its score before the
 * gate shipped. Filtering on read is therefore the only way to keep the screens clean without
 * re-fetching the feed, and it deliberately does **not** delete anything: a stale row stays in the
 * database, invisible, until the next refresh overwrites or expires it. Verdicts and reasons are
 * never touched, so a preference rejection (`camrip`, no PT-BR, wrong season) is still served.
 */
export const keepForSeriesTitle = <Row extends { title: string }>(
  rows: readonly Row[],
  aliases: readonly string[],
): Row[] => rows.filter((row) => namesSeries(row.title, aliases));

/**
 * Keep a release for the requested episode with the one pool predicate (T18.6).
 *
 * The same question is asked by the feed's read filter, the refresh's walk and persisted set, the
 * preview's candidate pool and the download pick, so it must have one answer: a release that names
 * the episode, or an unnumbered pack/batch. A batch whose title names only episode 300 is therefore
 * not kept for episode 1 — it is a candidate for 300 and on a series-level read. With no `episode`
 * in the query everything is kept (task T9.1 steps 6 and 8).
 */
export const keepForEpisode = (parsed: unknown, episode: number | undefined): boolean =>
  episode === undefined ? true : parsedProvidesEpisode(parsed, episode);

/**
 * One series' effective scoring preferences (series patch over global over defaults) plus the
 * derived title aliases, de-duplicated.
 */
export const scoringProfile = (
  series: Pick<Series, 'scoreProfile'>,
  aliases: readonly string[],
  global: SeriesScoreProfile | null = null,
): SeriesScoreProfile => {
  const base = resolveProfile(series.scoreProfile, global).profile;
  return mergeScoreProfile(base, { aliases: [...base.aliases, ...aliases] });
};

/**
 * Dedupe the merged feed by `infoHash` when present, else by `guid`, keeping the first occurrence
 * (task T9.1 step 5). Indexer order is the configured order, release order is the feed order.
 */
export const dedupeReleases = (releases: readonly RawRelease[]): RawRelease[] => {
  const seen = new Set<string>();
  const unique: RawRelease[] = [];

  for (const release of releases) {
    const byHash = release.infoHash !== null && release.infoHash !== '';
    const key = byHash ? `infoHash:${release.infoHash}` : `guid:${release.guid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(release);
  }

  return unique;
};
