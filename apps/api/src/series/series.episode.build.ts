import type { Episode, Release } from '../db/types.js';
import { isAired } from './series.airing.js';
import type { EpisodeDto } from './series.dto.js';
import { downloadOf, findEpisodeDownload } from './series.episode.download.js';
import {
  belongsToSeason,
  isPositiveInteger,
  namedNumbers,
  numericMax,
  RELEASING,
  seasonTotal,
} from './series.episode.rules.js';
import { announcedMax, projectAirDates } from './series.episode.schedule.js';
import { episodeStatusOf, playerStateOf } from './series.episode.status.js';
import type { EpisodeDownloadMatch, EpisodeListContext } from './series.episode.types.js';
import { toEpisodeDto } from './series.mapper.js';

/**
 * The complete episode list of one season (T9.10, T9.15, T9.17, T23.2, T47).
 *
 * One tracked item **is** one season of the franchise — the season it was when it was added
 * (`context.season`). The list therefore never leaves that season:
 *
 * 1. Only persisted rows of `context.season` are read; rows of any other season are invisible.
 * 2. Releases whose `parsed.season` is a positive integer other than `context.season` are ignored
 *    entirely: they contribute no number and no expected episode. Releases with no usable season
 *    belong to `context.season` (the common shape for season-less single-episode batches and
 *    movies).
 * 3. `episodesTotal` is the AniList episode count of this season and is authoritative whenever it
 *    is a positive integer: the season expects `1..episodesTotal`, and a number a release names
 *    above it — another cour, a franchise pack or a parse defect — never extends the list. Only
 *    when the total is unknown (`null` or zero) do the numbers a same-season release names extend
 *    the season, up to the highest of them. Persisted rows of the season are always listed,
 *    whatever their number.
 * 4. A season whose total is unknown and whose series is still `RELEASING` is extended by what
 *    AniList says is still coming: the last episode of the airing schedule and the announced next
 *    episode. A weekly show therefore carries the episode it is about to have as a row before it
 *    airs — with its `airDate` — instead of stopping at the last episode a release happened to
 *    name, which left nothing to show as pending and nothing for the sweep to grab once it aired.
 *    A series with a usable total, or one that is not releasing, gets no such row.
 * 5. A missing number becomes a synthetic row (`id: null`, `synthetic: true`), read-only by
 *    construction: there is no id to PATCH, no file, and the api never persists it.
 *
 * T23.2 adds the fact that closes the last hole: an episode of a `RELEASING` season at or beyond
 * the announced next episode has not aired, whatever the schedule says. Its row is `upcoming` and
 * carries a projected date (`projectAirDates`) when AniList stopped dating before the last episode —
 * so the screen never offers "pronto para baixar" for an episode that does not exist yet.
 *
 * T9.17 adds the three facts the row now answers: `airDate` (persisted row → AniList schedule →
 * release published date), `status` (file → active download → monitor flag) and `pack` (where the
 * episode sits inside a multi-episode torrent). The queue rows are passed in once, so the list
 * never queries per row.
 *
 * T26.1 adds `aired`, the same fact `status` reads but answered on its own: an episode whose date
 * already passed (or that sits before the announced next episode) has aired, and the screen can
 * say so without re-deriving it from `status`, which mixes in files and downloads.
 *
 * T47 adds `playback`, the file × player pair: `hasFile` says the bytes are in the library, the
 * player verdict says whether the player can open them. A row with a file whose last probe failed
 * is `failed` ("falha de preparo"), never `imported`; a row with no file is `no_file`, even when a
 * finished torrent still exists in the player.
 *
 * Nothing here writes, searches or reads a clock, and `parsed` is read defensively through the same
 * helpers `releases.coverage.ts` uses, so a garbage JSON column can never throw or invent an episode.
 */

/** The shape every row is built from, with the optional context filled in once. */
const normaliseContext = (context: EpisodeListContext): EpisodeListContext => ({
  seriesId: context.seriesId,
  monitored: context.monitored,
  season: isPositiveInteger(context.season) ? context.season : 1,
  airDates: context.airDates ?? {},
  airingStatus: context.airingStatus ?? null,
  nextEpisodeNumber: context.nextEpisodeNumber ?? null,
  downloads: context.downloads ?? [],
  playerVerdicts: context.playerVerdicts ?? new Map(),
  now: context.now,
});

/** The persisted rows of the season, by episode number; every other season is invisible. */
const persistedByNumber = (rows: readonly Episode[], season: number): Map<number, Episode> => {
  const persisted = new Map<number, Episode>();
  for (const row of rows) {
    if (row.season !== season) continue;
    persisted.set(row.number, row);
  }
  return persisted;
};

/** Every number a same-season release names, so an unknown total can still bound the season. */
const namedByReleases = (releases: readonly Release[], season: number): Set<number> => {
  const named = new Set<number>();
  for (const release of releases) {
    if (!belongsToSeason(release, season)) continue;
    for (const number of namedNumbers(release)) named.add(number);
  }
  return named;
};

/** How far the season reaches and which episode has not aired yet, per rules 3 and 4 above. */
interface SeasonPlan {
  /** The schedule the rows are read against: AniList's dates plus the projected ones (T23.2). */
  airDates: Record<number, string>;
  upperBound: number;
  /** The first number of a `RELEASING` season that has not aired; `null` when none is known. */
  firstUnaired: number | null;
}

/** The first episode AniList reports as not yet aired, when the status can still produce one. */
const firstUnairedOf = (context: EpisodeListContext): number | null =>
  context.airingStatus === RELEASING &&
  context.nextEpisodeNumber !== null &&
  context.nextEpisodeNumber !== undefined &&
  isPositiveInteger(context.nextEpisodeNumber)
    ? context.nextEpisodeNumber
    : null;

/**
 * The season's reach: a usable AniList total bounds it, and without one the numbers a same-season
 * release names keep extending it — while the series is still releasing, so does the airing
 * schedule, because the episode it is about to have belongs on the list before it airs.
 */
const planSeason = (
  context: EpisodeListContext,
  episodesTotal: number | null,
  persisted: ReadonlyMap<number, Episode>,
  named: ReadonlySet<number>,
): SeasonPlan => {
  const airDates = context.airDates ?? {};
  const total = seasonTotal(episodesTotal);
  const announced =
    total === 0 && context.airingStatus === RELEASING
      ? announcedMax(airDates, context.nextEpisodeNumber)
      : 0;
  const known = numericMax([...persisted.keys(), ...named], 0);
  const upperBound = total > 0 ? total : numericMax([known, announced], 0);
  return {
    // Projection never overwrites a known date, so the rows below the cutoff keep their dates.
    airDates: projectAirDates(
      airDates,
      context.nextEpisodeNumber,
      context.airingStatus,
      upperBound,
    ),
    upperBound,
    firstUnaired: firstUnairedOf(context),
  };
};

/** Every number the season lists: the persisted ones plus `1..upperBound`, ordered. */
const expectedNumbers = (persisted: ReadonlyMap<number, Episode>, upperBound: number): number[] => {
  const expected = new Set<number>(persisted.keys());
  for (let number = 1; number <= upperBound; number += 1) expected.add(number);
  return [...expected].sort((left, right) => left - right);
};

/** The air date the row answers: persisted row, then the schedule, then the release (T9.17). */
const airDateOf = (
  row: Episode,
  schedule: Record<number, string>,
  match: EpisodeDownloadMatch | null,
): string | null => row.airDate ?? schedule[row.number] ?? match?.publishedAt ?? null;

/** `aired` read against the same date and airing state the row shows (T26.1). */
const airedOf = (
  number: number,
  airDate: string | null,
  context: EpisodeListContext,
  now: Date,
): boolean =>
  isAired(
    number,
    airDate,
    {
      nextEpisodeNumber: context.nextEpisodeNumber ?? null,
      airingStatus: context.airingStatus ?? null,
    },
    now,
  );

const syntheticRow = (
  context: EpisodeListContext,
  number: number,
  match: EpisodeDownloadMatch | null,
  now: Date,
  unaired: boolean,
): EpisodeDto => {
  const airDate = context.airDates?.[number] ?? match?.publishedAt ?? null;
  return {
    id: null,
    seriesId: context.seriesId,
    season: context.season,
    number,
    title: null,
    airDate,
    monitored: context.monitored,
    hasFile: false,
    // A synthetic row has no persisted id, so no row can hold a watched marker for it (T45).
    watched: false,
    file: null,
    status: episodeStatusOf({
      hasFile: false,
      monitored: context.monitored,
      match,
      airDate,
      now,
      unaired,
    }),
    // T26.1: an announced episode that has not aired yet answers `false`; a row with no date and no
    // anchor also answers `false`, because that is what `isAired` says about an unknown date. A
    // closed series answers `true` for every number (T27), dates or not.
    aired: airedOf(number, airDate, context, now),
    download: downloadOf(match),
    pack: match?.pack ?? null,
    synthetic: true,
    // A synthetic row has no id, so no progress row can name it (T37 F5); the hub-wide layer that
    // answers `thumbUrl` reads the same persisted rows and therefore skips it too.
    progress: null,
    thumbUrl: null,
    // T47: no persisted row means no `episode_files` row, so there is nothing to play either.
    playback: { state: 'no_file', reason: null },
  };
};

/** Everything one row needs, computed once for the whole list. */
interface BuildState {
  readonly context: EpisodeListContext;
  readonly plan: SeasonPlan;
  readonly persisted: ReadonlyMap<number, Episode>;
  readonly now: Date;
}

/** One row of the list: the persisted DTO when there is a row, a synthetic one when there is not. */
const episodeRow = (number: number, state: BuildState): EpisodeDto => {
  const { context, plan, persisted, now } = state;
  const unaired = plan.firstUnaired !== null && number >= plan.firstUnaired;
  const match = findEpisodeDownload(context.downloads ?? [], context.season, number);
  const row = persisted.get(number);
  if (row === undefined) return syntheticRow(context, number, match, now, unaired);

  // T47: the player verdict this episode's file got on its last probe (absent when nobody has
  // asked the player yet, which is not a failure).
  const airDate = airDateOf(row, plan.airDates, match);
  const playback = playerStateOf(
    row.hasFile,
    context.playerVerdicts?.get(number) ?? null,
    row.file !== null,
  );
  return {
    ...toEpisodeDto(row, {
      airDates: plan.airDates,
      publishedAt: match?.publishedAt ?? null,
      status: episodeStatusOf({
        hasFile: row.hasFile,
        monitored: row.monitored,
        match,
        airDate,
        now,
        unaired,
        player: playback,
      }),
      aired: airedOf(number, airDate, context, now),
      download: downloadOf(match),
      pack: match?.pack ?? null,
    }),
    playback,
  };
};

/**
 * The complete, ordered episode list of the series' season: persisted rows win, expected numbers
 * without a row become synthetic rows, ordered by `number` ascending.
 */
export const buildEpisodeList = (
  rows: readonly Episode[],
  releases: readonly Release[],
  episodesTotal: number | null,
  context: EpisodeListContext,
): EpisodeDto[] => {
  const seriesContext = normaliseContext(context);
  const persisted = persistedByNumber(rows, seriesContext.season);
  const named = namedByReleases(releases, seriesContext.season);
  const plan = planSeason(seriesContext, episodesTotal, persisted, named);
  const state: BuildState = {
    context: { ...seriesContext, airDates: plan.airDates },
    plan,
    persisted,
    now: new Date(seriesContext.now ?? ''),
  };
  return expectedNumbers(persisted, plan.upperBound).map((number) => episodeRow(number, state));
};
