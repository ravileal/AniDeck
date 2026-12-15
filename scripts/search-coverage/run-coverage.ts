#!/usr/bin/env node
/**
 * Search-coverage harness (run anime-tracker-search-coverage, executor-1, etapa A/B).
 *
 * Repeatable experiment script: for one anime/episode it asks the REAL indexers for the full
 * candidate pool, parses and scores every item with the shipped scorer, then applies the shipped
 * selection rule and emits JSON with the whole pool, the motor's choice and the closest rivals.
 * It never touches the motor: on API drift it adapts here and the difference goes to the manager.
 *
 * Real signatures this file consumes (base origin/develop 571761b):
 * - `getIndexers(names?, options?) -> IndexerAdapter[]`      packages/indexers/src/registry.ts:54
 * - `adapter.search({title, season?, episode?, absolute?, categories, browsePages?})`
 *                                                            packages/indexers/src/port.ts:17,78
 * - `parseRelease(title, values?, category?, description?) -> ParsedRelease`
 *                                                            packages/indexers/src/parse.ts:105
 * - `scoreRelease(parsed, raw, profile?, context?) -> ScoredRelease`
 *                                                            packages/indexers/src/score/base.ts:35
 * - `scoreWithContext(parsed, raw, profile, context) -> ScoredRelease` (season gate on top)
 *                                                            packages/indexers/src/score/context.ts:96
 * - `mergeScoreProfile(base?, patch?) -> SeriesScoreProfile`; defaults carry `aliases: []` and
 *   `categories: ['1_3', '1_2']`                               packages/indexers/src/profile/assembly.ts:34
 * - `selectBestReleaseForEpisode(releases, episode) -> SelectableRelease | null`, plus
 *   `rankReleasesForEpisode`, `compareReleases` (verdict, score, seeders, fetchedAt, id) and
 *   `parsedProvidesEpisode`                                   apps/api/src/series/series.selection.ts:86,117,126,162
 *   `SelectableRelease = {id:number, verdict, score, seeders:number|null, fetchedAt:string, parsed}`.
 * - Search shape mirrors the app: at most 3 titles per indexer, browse pass bought for the primary
 *   title only, answers merged by guid/infoHash      apps/api/src/releases/releases.providers.ts
 *                                                    apps/api/src/releases/releases.requests.ts
 *
 * Run it (from the worktree root; the indexers package must be built once, exactly like
 * scripts/probe-indexers.sh does):
 *   ln -s /home/ravi/projects/AniDeck/node_modules node_modules   # reuse, never reinstall
 *   ./node_modules/.bin/tsc -p packages/indexers/tsconfig.json
 *   node scripts/search-coverage/run-coverage.ts --query "Frieren" --season 1 --episode 5
 *   node scripts/search-coverage/run-coverage.ts --sample <path/to/sample.json> --out scripts/search-coverage/raw-pool.json
 *
 * Smoke mode defaults to `aliases: []` (no title gate, the pre-T9.2 profile behaviour). Pass
 * `--aliases "Title A,Title B"` to mirror a tracked series. Sample mode takes the entry aliases as
 * the profile gate and `queries` (falling back to aliases/title) as the search titles.
 *
 * Raw probe (`1_4` queryVariants, D6): this harness is title-only — it never reads the release
 * page production uses to settle `subs=unknown`, so probe acceptance must not be read as "raw was
 * accepted". Measured: parsed `subs=raw` items were accepted 0/78 (76 in the probe pool, 2 in the
 * main pools), while every accepted probe item was a TokyoTosho generic-category (`Anime`) row
 * parsed `subs=unknown` (probe choices scored 38 and 32, seeders null). The raw gate holds on
 * raw-labelled items; unknown title-only rows are a classification limit of this harness, not
 * motor evidence.
 *
 * Fields that have no persisted identity yet get harness identities, documented in the output:
 * `poolId` is the 1-based position in the merged pool (the DB `id` is assigned at persist time,
 * which this read-only harness never does) and `fetchedAt` is the feed `publishedAt`, falling back
 * to the run start. Both only feed the comparator's last tiebreaks.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  NYAA_BROWSE_PAGE_LIMIT,
  IndexerUnavailableError,
  getIndexers,
  mergeScoreProfile,
  namesSeries,
  parseRelease,
  scoreRelease,
  scoreWithContext,
} from '../../packages/indexers/dist/index.js';
import type {
  IndexerAdapter,
  ParsedRelease,
  RawRelease,
  ReleaseContext,
  ScoredRelease,
  SeriesScoreProfile,
  TitleQuery,
} from '../../packages/indexers/dist/index.js';
import {
  compareReleases,
  isDeadRelease,
  parsedProvidesEpisode,
  rankReleasesForEpisode,
  selectBestReleaseForEpisode,
} from '../../apps/api/src/series/series.selection.ts';
import type { SelectableRelease } from '../../apps/api/src/series/series.selection.ts';

/** One episode a search is scored for; `episode` absent means the movie/ranking mode. */
interface EpisodeCase {
  readonly label?: string;
  readonly season?: number;
  readonly episode?: number;
  readonly absolute?: number;
  readonly episodesTotal?: number;
  /** Raw manifest policy text; only "maior episodio numerado presente no pool" is resolved here. */
  readonly episodePolicy?: string;
}

/** A manifest `queryVariants` probe: extra search outside the production shape (e.g. raw `1_4`). */
interface QueryVariant {
  readonly label: string;
  readonly title: string;
  readonly season?: number;
  readonly categories: readonly string[];
}

/** Normalised sample entry: whatever schema the manifest uses lands here, once. */
interface SampleEntry {
  readonly id: string;
  readonly title: string;
  readonly profiles: readonly string[];
  readonly aliases: readonly string[];
  readonly queries: readonly string[];
  readonly cases: readonly EpisodeCase[];
  readonly variants: readonly QueryVariant[];
  readonly raw: unknown;
}

interface PoolItem {
  poolId: number;
  guid: string;
  infoHash: string | null;
  indexer: string;
  title: string;
  link: string;
  torrentUrl: string | null;
  sizeBytes: number;
  seeders: number | null;
  leechers: number | null;
  category: string | null;
  trusted: boolean;
  publishedAt: string | null;
  parsed: ParsedRelease;
  score: number;
  verdict: ScoredRelease['verdict'];
  rejectedReason: string | null;
  reasons: readonly string[];
  coversEpisode: boolean | null;
  dead: boolean;
  foundByQueries: readonly string[];
  selectable: SelectableRelease;
}

interface SearchFailure {
  readonly indexer: string;
  readonly query: string;
  readonly error: string;
  readonly indexerId: string | null;
  readonly url: string | null;
  readonly status: number | null;
  readonly retryable: boolean | null;
}

const MAX_TITLES_PER_INDEXER = 3;
const repoRoot = new URL('../../', import.meta.url).pathname;

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_.,:=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function baseSha(): string {
  const git = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return git.status === 0 ? git.stdout.trim() : 'unknown';
}

interface Cli {
  readonly queries: string[];
  readonly aliases: string[] | null;
  readonly samplePath: string | null;
  readonly outPath: string | null;
  readonly indexers: string[];
  readonly season?: number;
  readonly episode?: number;
  readonly absolute?: number;
  readonly episodesTotal?: number;
  readonly browsePages: number;
}

function parseCli(argv: readonly string[]): Cli {
  const queries: string[] = [];
  let aliases: string[] | null = null;
  let samplePath: string | null = null;
  let outPath: string | null = null;
  let indexers: string[] = ['nyaa', 'tokyotosho'];
  let season: number | undefined;
  let episode: number | undefined;
  let absolute: number | undefined;
  let episodesTotal: number | undefined;
  let browsePages: number = NYAA_BROWSE_PAGE_LIMIT;

  const needValue = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${flag}`);
    return value;
  };
  const toInt = (flag: string, value: string): number => {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isInteger(parsed))
      throw new Error(`${flag} expects an integer, got ${JSON.stringify(value)}`);
    return parsed;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') throw new Error('HELP');
    else if (arg === '--query') {
      queries.push(needValue(arg, i));
      i += 1;
    } else if (arg === '--aliases') {
      aliases = needValue(arg, i)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      i += 1;
    } else if (arg === '--sample') {
      samplePath = needValue(arg, i);
      i += 1;
    } else if (arg === '--out') {
      outPath = needValue(arg, i);
      i += 1;
    } else if (arg === '--indexers') {
      indexers = needValue(arg, i)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      i += 1;
    } else if (arg === '--season') {
      season = toInt(arg, needValue(arg, i));
      i += 1;
    } else if (arg === '--episode') {
      episode = toInt(arg, needValue(arg, i));
      i += 1;
    } else if (arg === '--absolute') {
      absolute = toInt(arg, needValue(arg, i));
      i += 1;
    } else if (arg === '--episodes-total') {
      episodesTotal = toInt(arg, needValue(arg, i));
      i += 1;
    } else if (arg === '--browse-pages') {
      browsePages = toInt(arg, needValue(arg, i));
      i += 1;
    } else if (arg === '--no-browse') browsePages = 0;
    else if (arg?.startsWith('--')) throw new Error(`unknown flag ${arg}`);
    else throw new Error(`unexpected argument ${JSON.stringify(arg)}`);
  }

  if (samplePath === null && queries.length === 0) {
    throw new Error('give --query <title> (smoke) or --sample <path> (manifest)');
  }
  if (samplePath !== null && queries.length > 0)
    throw new Error('--sample and --query are mutually exclusive');
  return {
    queries,
    aliases,
    samplePath,
    outPath,
    indexers,
    season,
    episode,
    absolute,
    episodesTotal,
    browsePages,
  };
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const asString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

const asStringList = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap((item) => asStringList(item));
  if (typeof value === 'string')
    return value
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
  if (typeof value === 'object' && value !== null)
    return Object.values(value as Record<string, unknown>).flatMap(asStringList);
  return [];
};

const asInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) ? value : undefined;

/** Tolerant manifest reader: the frozen sample schema belongs to executor-2; this accepts the obvious shapes. */
function readSample(path: string): SampleEntry[] {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : ((asRecord(parsed).entries as unknown[]) ??
      (asRecord(parsed).sample as unknown[]) ??
      (asRecord(parsed).items as unknown[]) ??
      []);
  if (!Array.isArray(list) || list.length === 0)
    throw new Error(`no entries found in sample ${path}`);

  return list.map((entry) => {
    const record = asRecord(entry);
    const aliases = asStringList(record.aliases ?? record.titles ?? record.titleAliases);
    const queries = asStringList(record.queries ?? record.searchQueries);
    const titleObject = asRecord(record.title);
    const title =
      asString(record.title) ??
      asString(titleObject.romaji) ??
      asString(record.name) ??
      aliases[0] ??
      queries[0] ??
      'unknown';
    const searchTitles = queries.length > 0 ? queries : aliases.length > 0 ? aliases : [title];
    const context = asRecord(record.context);
    const season = asInt(record.season) ?? asInt(context.season);
    const episodesTotal = asInt(record.episodesTotal) ?? asInt(context.episodesTotal);
    const rawTests = record.testCases ?? record.episodes ?? record.episodeTests ?? record.tests;
    const tests: EpisodeCase[] = [];
    if (Array.isArray(rawTests)) {
      for (const test of rawTests) {
        if (typeof test === 'number') tests.push({ season, episode: test, episodesTotal });
        else {
          const t = asRecord(test);
          tests.push({
            label: asString(t.label) ?? undefined,
            season: asInt(t.season) ?? season,
            episode: asInt(t.episode) ?? asInt(t.number),
            absolute: asInt(t.absolute),
            episodesTotal: asInt(t.episodesTotal) ?? episodesTotal,
            episodePolicy: asString(t.episodePolicy) ?? undefined,
          });
        }
      }
    }
    if (tests.length === 0) {
      tests.push({
        season,
        episode: asInt(record.episode) ?? asInt(context.episode),
        absolute: asInt(record.absolute),
        episodesTotal,
      });
    }
    const variants: QueryVariant[] = [];
    if (Array.isArray(record.queryVariants)) {
      for (const rawVariant of record.queryVariants) {
        const v = asRecord(rawVariant);
        const variantTitle = asString(v.title);
        if (variantTitle === null) continue;
        variants.push({
          label: asString(v.label) ?? variantTitle,
          title: variantTitle,
          season: asInt(v.season) ?? season,
          categories: asStringList(v.categories),
        });
      }
    }
    const profiles = asStringList(record.profiles ?? record.profile);
    return {
      id: asString(record.id) ?? title,
      title,
      profiles,
      aliases,
      queries: searchTitles,
      cases: tests,
      variants,
      raw: entry,
    };
  });
}

/** Same identity rule as the app merge: infoHash (case-insensitive) is strong, guid always kept. */
function mergePool(collected: readonly RawRelease[]): RawRelease[] {
  const seen = new Set<string>();
  const merged: RawRelease[] = [];
  for (const release of collected) {
    const keys = [`guid:${release.guid}`];
    const hash = release.infoHash?.trim().toLowerCase();
    if (hash) keys.push(`hash:${hash}`);
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    merged.push(release);
  }
  return merged;
}

function failureOf(indexer: string, query: string, error: unknown): SearchFailure {
  if (error instanceof IndexerUnavailableError) {
    return {
      indexer,
      query,
      error: error.message,
      indexerId: error.indexer,
      url: error.url,
      status: error.status,
      retryable: error.retryable,
    };
  }
  return {
    indexer,
    query,
    error: error instanceof Error ? error.message : String(error),
    indexerId: null,
    url: null,
    status: null,
    retryable: null,
  };
}

interface Collected {
  readonly pool: RawRelease[];
  readonly parsed: readonly ParsedRelease[];
  readonly failures: SearchFailure[];
  readonly answered: number;
  /** poolId (1-based, merged order) -> search titles that returned this release. */
  readonly provenance: ReadonlyMap<number, readonly string[]>;
}

const releaseKeysOf = (release: RawRelease): string[] => {
  const keys = [`guid:${release.guid}`];
  const hash = release.infoHash?.trim().toLowerCase();
  if (hash) keys.push(`hash:${hash}`);
  return keys;
};

/**
 * Ask every title to every adapter, in order (deterministic), mirroring the app's request shape.
 * The episode never enters the pool shape (adapters do not put it in the URL), so the caller
 * caches one collection per (titles, season, categories) and re-scores it per episode case.
 */
async function collectPool(
  adapters: readonly IndexerAdapter[],
  titles: readonly string[],
  profile: SeriesScoreProfile,
  season: number | undefined,
  categories: readonly string[],
  browsePages: number,
): Promise<Collected> {
  const collected: { raw: RawRelease; query: string }[] = [];
  const failures: SearchFailure[] = [];
  let answered = 0;
  for (const adapter of adapters) {
    for (const [index, title] of titles.entries()) {
      const query: TitleQuery = {
        title,
        categories: [...categories],
        ...(index === 0 && browsePages > 0 ? { browsePages } : {}),
        ...(season === undefined ? {} : { season }),
      };
      try {
        for (const raw of await adapter.search(query)) collected.push({ raw, query: title });
        answered += 1;
      } catch (error) {
        failures.push(failureOf(adapter.id, title, error));
      }
    }
  }
  const pool = mergePool(collected.map((entry) => entry.raw));
  const byKey = new Map<string, Set<string>>();
  for (const { raw, query } of collected) {
    for (const key of releaseKeysOf(raw)) {
      const set = byKey.get(key) ?? new Set<string>();
      set.add(query);
      byKey.set(key, set);
    }
  }
  const provenance = new Map<number, readonly string[]>();
  pool.forEach((raw, index) => {
    const found = new Set<string>();
    for (const key of releaseKeysOf(raw))
      for (const query of byKey.get(key) ?? []) found.add(query);
    provenance.set(index + 1, [...found]);
  });
  return {
    pool,
    parsed: pool.map((raw) => parseRelease(raw.title, profile.values, raw.category)),
    failures,
    answered,
    provenance,
  };
}

function scorePool(
  collected: Collected,
  profile: SeriesScoreProfile,
  caseOf: EpisodeCase,
  runStart: string,
): PoolItem[] {
  const context: ReleaseContext = {
    ...(caseOf.season === undefined ? {} : { season: caseOf.season }),
    ...(caseOf.episode === undefined ? {} : { episode: caseOf.episode }),
    ...(caseOf.episodesTotal === undefined ? {} : { episodesTotal: caseOf.episodesTotal }),
  };
  const withContext = caseOf.season !== undefined || caseOf.episode !== undefined;
  return collected.pool.map((raw, index) => {
    const parsed = collected.parsed[index] as ParsedRelease;
    const scored = withContext
      ? scoreWithContext(parsed, raw, profile, context)
      : scoreRelease(parsed, raw, profile, context);
    const fetchedAt = raw.publishedAt?.toISOString() ?? runStart;
    const selectable: SelectableRelease = {
      id: index + 1,
      verdict: scored.verdict,
      score: scored.score,
      seeders: raw.seeders,
      fetchedAt,
      parsed,
    };
    return {
      poolId: index + 1,
      guid: raw.guid,
      infoHash: raw.infoHash,
      indexer: raw.indexer,
      title: raw.title,
      link: raw.link,
      torrentUrl: raw.torrentUrl,
      sizeBytes: raw.size,
      seeders: raw.seeders,
      leechers: raw.leechers,
      category: raw.category,
      trusted: raw.trusted,
      publishedAt: raw.publishedAt?.toISOString() ?? null,
      parsed,
      score: scored.score,
      verdict: scored.verdict,
      rejectedReason: scored.rejectedReason,
      reasons: scored.reasons,
      coversEpisode:
        caseOf.episode === undefined ? null : parsedProvidesEpisode(parsed, caseOf.episode),
      dead: isDeadRelease(raw),
      foundByQueries: collected.provenance.get(index + 1) ?? [],
      selectable: { ...selectable, id: index + 1 },
    };
  });
}

const bySeedersAlive = (left: PoolItem, right: PoolItem): number => {
  if (left.seeders === null && right.seeders === null) return 0;
  if (left.seeders === null) return 1;
  if (right.seeders === null) return -1;
  return right.seeders - left.seeders;
};

function publicItem(item: PoolItem): Record<string, unknown> {
  const { selectable: _selectable, ...rest } = item;
  return rest;
}

/** Searched pools are cached: the pool does not depend on the episode, only the scoring does. */
type PoolCache = Map<string, Promise<Collected>>;

async function collectCached(
  cache: PoolCache,
  adapters: readonly IndexerAdapter[],
  titles: readonly string[],
  profile: SeriesScoreProfile,
  season: number | undefined,
  categories: readonly string[],
  browsePages: number,
): Promise<Collected> {
  const key = JSON.stringify([titles, season ?? null, categories, browsePages]);
  let pending = cache.get(key);
  if (pending === undefined) {
    pending = collectPool(adapters, titles, profile, season, categories, browsePages);
    cache.set(key, pending);
  }
  return pending;
}

/**
 * "Maior episodio numerado presente no pool": max episode named by pool items that name THIS
 * series. D4 (coverage run, measured): the ungated scan resolved S01 to episode 13 from
 * `[Commie] Ore no Kanojo to Osananajimi ga Shuraba Sugiru - 13` (another series returned by the
 * generic query, rejected title_mismatch), invalidating the case; gated by `namesSeries` the
 * same pool resolves to the real current episode (10, with WF PT-BR present). With no aliases
 * `namesSeries` is no gate, matching the scorer's own behaviour in smoke mode.
 */
function resolveEpisodePolicy(
  collected: Collected,
  policy: string | undefined,
  aliases: readonly string[],
): { episode?: number; maxNamed: number | null; namingMax: number } {
  if (policy === undefined || !policy.includes('maior episodio numerado'))
    return { maxNamed: null, namingMax: 0, episode: undefined };
  let maxNamed: number | null = null;
  let namingMax = 0;
  collected.pool.forEach((raw, index) => {
    if (!namesSeries(raw.title, aliases)) return;
    for (const episode of (collected.parsed[index] as ParsedRelease).episodes) {
      if (maxNamed === null || episode > maxNamed) {
        maxNamed = episode;
        namingMax = 1;
      } else if (episode === maxNamed) namingMax += 1;
    }
  });
  return { episode: maxNamed === null ? undefined : maxNamed, maxNamed, namingMax };
}

async function runCase(
  adapters: readonly IndexerAdapter[],
  entry: SampleEntry,
  caseOf: EpisodeCase,
  profile: SeriesScoreProfile,
  cache: PoolCache,
  browsePages: number,
  runStart: string,
  variant: QueryVariant | null,
  diagnosticTitles: readonly string[],
  includeDiagnostic: boolean,
): Promise<Record<string, unknown>> {
  const productionTitles =
    variant === null ? entry.queries.slice(0, MAX_TITLES_PER_INDEXER) : [variant.title];
  const searchCategories = variant === null ? [...profile.categories] : [...variant.categories];
  const searchSeason = variant?.season ?? caseOf.season;
  const collected = await collectCached(
    cache,
    adapters,
    productionTitles,
    profile,
    searchSeason,
    searchCategories,
    variant === null ? browsePages : 0,
  );
  const { failures, answered } = collected;
  const resolved = resolveEpisodePolicy(collected, caseOf.episodePolicy, profile.aliases ?? []);
  const effective: EpisodeCase = {
    ...caseOf,
    season: searchSeason,
    episode: caseOf.episode ?? resolved.episode,
  };
  const items = scorePool(collected, profile, effective, runStart);
  const selectables = items.map((item) => item.selectable);
  const mode = effective.episode === undefined ? 'ranked' : 'episode';
  const ranked =
    mode === 'episode'
      ? rankReleasesForEpisode(selectables, effective.episode as number)
      : selectables
          .filter((s) => s.verdict === 'accepted' && !isDeadRelease(s))
          .sort(compareReleases);
  const choiceRow =
    mode === 'episode'
      ? selectBestReleaseForEpisode(selectables, effective.episode as number)
      : (ranked[0] ?? null);
  const byId = new Map(items.map((item) => [item.poolId, item]));
  const choice = choiceRow === null ? null : (byId.get(choiceRow.id) ?? null);
  const choiceRank =
    choiceRow === null ? null : ranked.findIndex((row) => row.id === choiceRow.id) + 1;
  const choicePercentile =
    choiceRank === null
      ? null
      : ranked.length <= 1
        ? 100
        : Math.round((1 - (choiceRank - 1) / (ranked.length - 1)) * 1000) / 10;
  const alive = items.filter((item) => !item.dead && item.seeders !== null);
  const bestBySeeders = [...alive].sort(bySeedersAlive)[0] ?? null;
  // Rival = another release the grab could actually take (inside the ranked pool), not any live
  // row: a rejected foreign-season title with many seeders is evidence, but never an alternative.
  const rankedItems = ranked.flatMap((row) => byId.get(row.id) ?? []);
  const rivals =
    choice === null ? rankedItems : rankedItems.filter((item) => item.poolId !== choice.poolId);
  const bestRivalBySeeders = [...rivals].sort(bySeedersAlive)[0] ?? null;
  const bestRivalByScore = [...rivals].sort((a, b) => b.score - a.score)[0] ?? null;
  const bestByScore = [...items].sort((a, b) => b.score - a.score)[0] ?? null;
  const perIndexerCounts: Record<string, number> = {};
  for (const item of items)
    perIndexerCounts[item.indexer] = (perIndexerCounts[item.indexer] ?? 0) + 1;
  const perQuery = productionTitles.map((query) => ({
    query,
    poolItemsFound: items.filter((item) => item.foundByQueries.includes(query)).length,
    failures: failures.filter((f) => f.query === query).length,
  }));

  // Diagnostic-only titles (manifest queries beyond the production cap of 3, e.g. S08 alias
  // isolation): searched and scored separately, never merged into the production pool above.
  let diagnosticPools: Record<string, unknown>[] | null = null;
  if (includeDiagnostic && variant === null && diagnosticTitles.length > 0) {
    diagnosticPools = [];
    for (const title of diagnosticTitles) {
      const diag = await collectCached(
        cache,
        adapters,
        [title],
        profile,
        searchSeason,
        searchCategories,
        0,
      );
      const diagItems = scorePool(diag, profile, effective, runStart);
      diagnosticPools.push({
        query: title,
        poolSize: diagItems.length,
        answeredSearches: diag.answered,
        failures: diag.failures,
        pool: diagItems.map(publicItem),
      });
    }
  }

  return {
    entryId: entry.id,
    title: entry.title,
    profiles: entry.profiles,
    label: caseOf.label ?? null,
    variant:
      variant === null
        ? null
        : { label: variant.label, title: variant.title, categories: [...variant.categories] },
    season: effective.season ?? null,
    episode: effective.episode ?? null,
    episodePolicy: caseOf.episodePolicy ?? null,
    resolvedEpisode: caseOf.episode === undefined ? (resolved.episode ?? null) : null,
    resolvedMaxNamedInPool: resolved.maxNamed,
    policyNamingMax: resolved.namingMax,
    absolute: caseOf.absolute ?? null,
    episodesTotal: caseOf.episodesTotal ?? null,
    selectionMode: mode,
    searchedTitles: productionTitles,
    poolSize: items.length,
    perIndexerCounts,
    perQuery,
    answeredSearches: answered,
    failures,
    pool: items.map(publicItem),
    rankedPoolIds: ranked.map((row) => row.id),
    choice: choice === null ? null : publicItem(choice),
    choiceRank,
    choicePercentile,
    rankedCount: ranked.length,
    bestBySeedersAlive: bestBySeeders === null ? null : publicItem(bestBySeeders),
    bestAlternativeBySeeders: bestRivalBySeeders === null ? null : publicItem(bestRivalBySeeders),
    bestAlternativeByScore: bestRivalByScore === null ? null : publicItem(bestRivalByScore),
    bestByScore: bestByScore === null ? null : publicItem(bestByScore),
    diagnosticPools,
  };
}

async function main(): Promise<void> {
  let cli: Cli;
  try {
    cli = parseCli(process.argv.slice(2));
  } catch (error) {
    if (error instanceof Error && error.message === 'HELP') {
      process.stdout.write(
        'usage: node scripts/search-coverage/run-coverage.ts --query <title> [--season N] [--episode N] [--aliases a,b] [--indexers nyaa,tokyotosho] [--no-browse|--browse-pages N] [--out path]\n       node scripts/search-coverage/run-coverage.ts --sample <path> [--out path]\npre-step: ./node_modules/.bin/tsc -p packages/indexers/tsconfig.json\n',
      );
      return;
    }
    throw error;
  }

  const runStart = new Date().toISOString();
  const sha = baseSha();
  const adapters = getIndexers(cli.indexers.length > 0 ? cli.indexers : undefined);

  const entries: SampleEntry[] =
    cli.samplePath !== null
      ? readSample(cli.samplePath)
      : [
          {
            id: 'smoke',
            title: cli.queries[0] ?? 'unknown',
            profiles: [],
            aliases: cli.aliases ?? [],
            queries: cli.queries,
            cases: [
              {
                season: cli.season,
                episode: cli.episode,
                absolute: cli.absolute,
                episodesTotal: cli.episodesTotal,
              },
            ],
            variants: [],
            raw: null,
          },
        ];

  const results: Record<string, unknown>[] = [];
  const cache: PoolCache = new Map();
  let anyAnswered = false;
  const noteAnswered = (result: Record<string, unknown>): void => {
    if (typeof result.answeredSearches === 'number' && result.answeredSearches > 0)
      anyAnswered = true;
  };
  for (const entry of entries) {
    const profile = mergeScoreProfile(undefined, {
      aliases: entry.aliases.length > 0 ? [...entry.aliases] : [],
    });
    // Manifest queries beyond the production cap (MAX_ALIAS_QUERIES=3) stay diagnostic-only.
    const diagnosticTitles = entry.queries.slice(MAX_TITLES_PER_INDEXER);
    let firstCase = true;
    for (const caseOf of entry.cases) {
      const result = await runCase(
        adapters,
        entry,
        caseOf,
        profile,
        cache,
        cli.browsePages,
        runStart,
        null,
        diagnosticTitles,
        firstCase,
      );
      noteAnswered(result);
      results.push(result);
      firstCase = false;
    }
    for (const variant of entry.variants) {
      for (const caseOf of entry.cases) {
        const result = await runCase(
          adapters,
          entry,
          caseOf,
          profile,
          cache,
          cli.browsePages,
          runStart,
          variant,
          [],
          false,
        );
        noteAnswered(result);
        results.push(result);
      }
    }
    process.stderr.write(`done ${entry.id} (${results.length} results so far)\n`);
  }

  const runArgs = process.argv.slice(2).map(shellQuote).join(' ');
  const report = {
    generatedAt: runStart,
    baseSha: sha,
    baseNote:
      'etapa B run at contracted base 571761b; origin/develop advanced to fb754d6 during the run with an empty packages/indexers diff (manager measurement, re-verified with git diff before the run)',
    samplePath: cli.samplePath,
    mode: cli.samplePath === null ? 'smoke' : 'sample',
    indexers: adapters.map((adapter) => adapter.id),
    profile: {
      aliasesBakedPerEntry:
        'see results[].title gate via entry aliases in sample mode; smoke default []',
    },
    reproduction: {
      build: './node_modules/.bin/tsc -p packages/indexers/tsconfig.json',
      run: `node scripts/search-coverage/run-coverage.ts ${runArgs}`.trim(),
      note: 'worktree root as cwd; node_modules may be a symlink to the main checkout (see header)',
    },
    resultCount: results.length,
    results,
  };

  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (cli.outPath !== null) {
    writeFileSync(cli.outPath, json);
    process.stderr.write(`wrote ${cli.outPath} (${results.length} result(s))\n`);
  } else {
    process.stdout.write(json);
  }
  if (!anyAnswered) process.exitCode = 2;
}

main().catch((error: unknown) => {
  process.stderr.write(`run-coverage: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
