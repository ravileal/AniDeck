import type { Episode, QueueItemWithContext, Release } from '../db/types.js';
import { parsedEpisodes, parsedSeason } from '../releases/releases.coverage.js';
import type { EpisodeDto, EpisodePackDto, EpisodeStatus } from './series.dto.js';
import { toEpisodeDto } from './series.mapper.js';

/**
 * Complete episode list of one season (tasks T9.10, T9.15, T9.17).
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
 * T9.17 adds the three facts the row now answers: `airDate` (persisted row → AniList schedule →
 * release published date), `status` (file → active download → monitor flag) and `pack` (where the
 * episode sits inside a multi-episode torrent). The queue rows are passed in once, so the list
 * never queries per row.
 *
 * Nothing here writes, searches or reads a clock, and `parsed` is read defensively through the same
 * helpers `releases.coverage.ts` uses, so a garbage JSON column can never throw or invent an episode.
 */

/** Series-level facts a synthetic row cannot derive from a row or a release. */
export interface EpisodeListContext {
  seriesId: number;
  monitored: boolean;
  /** The only season this series owns (T9.15). */
  season: number;
  /** `episode number → ISO-8601 UTC`, from the AniList airing schedule (T9.17). */
  airDates?: Record<number, string>;
  /** AniList `status` verbatim (`RELEASING`, `FINISHED`, …), `null` when unknown (T10.1). */
  airingStatus?: string | null;
  /**
   * The first episode AniList reports as not yet aired (T10.1): the floor of a season whose count
   * AniList does not know.
   */
  nextEpisodeNumber?: number | null;
  /** Queue rows of the series joined with their release, newest first (T9.17). */
  downloads?: readonly QueueItemWithContext[];
  /**
   * The clock the `upcoming`/`ready` split is read against, ISO-8601 (T20.1). The module never
   * reads a clock itself; a missing or invalid value makes `isUpcoming` answer `false`.
   */
  now?: string;
}

/**
 * States that mean "a download is working on this episode" (T9.17). `queued` is deliberately out:
 * the contract only calls the episode `downloading` once the torrent was published.
 */
export const DOWNLOADING_QUEUE_STATES = ['published', 'downloading', 'importing'] as const;

/** One episode's covering download: the active row if there is one, else the newest in any state. */
export interface EpisodeDownloadMatch {
  item: QueueItemWithContext;
  /** The item is in `published|downloading|importing`. */
  active: boolean;
  /** Position inside a multi-episode torrent; `null` for a single-episode download. */
  pack: EpisodePackDto | null;
  /** The release's feed date, which becomes the episode's last-resort air date. */
  publishedAt: string | null;
}

const isPositiveInteger = (value: number): boolean => Number.isInteger(value) && value > 0;

const isDownloading = (state: QueueItemWithContext['state']): boolean =>
  (DOWNLOADING_QUEUE_STATES as readonly string[]).includes(state);

/** Newest by `createdAt`, with the id as a deterministic tie-break. */
const newestFirst = (items: readonly QueueItemWithContext[]): QueueItemWithContext[] =>
  [...items].sort(
    (left, right) =>
      right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id),
  );

const packOf = (item: QueueItemWithContext, number: number): EpisodePackDto | null => {
  const ordered = [...new Set(item.episodes)].sort((left, right) => left - right);
  if (ordered.length <= 1) return null;
  const index = ordered.indexOf(number);
  return index < 0 ? null : { position: index + 1, total: ordered.length };
};

/**
 * The queue item behind an episode: the newest active one covering `(season, number)`; when none
 * is active, the newest in any state (an imported episode still shows the torrent that produced
 * its file). A row is covering when its season matches and its `episodes` array names the number.
 */
export const findEpisodeDownload = (
  downloads: readonly QueueItemWithContext[],
  season: number,
  number: number,
): EpisodeDownloadMatch | null => {
  const covering = downloads.filter(
    (item) => item.season === season && item.episodes.includes(number),
  );
  if (covering.length === 0) return null;

  const active = covering.filter((item) => isDownloading(item.state));
  const item = newestFirst(active.length > 0 ? active : covering)[0];
  if (item === undefined) return null;

  return {
    item,
    active: isDownloading(item.state),
    pack: packOf(item, number),
    publishedAt: item.release?.publishedAt ?? null,
  };
};

/**
 * `true` only when `airDate` parses to a date after `now` (T20.1). `null`, empty and unparseable
 * values are not upcoming: an unknown date is "ready", because the tracker can grab it and the
 * airing scan is what knows better.
 */
export const isUpcoming = (airDate: string | null, now: Date): boolean => {
  if (airDate === null || airDate.trim() === '') return false;
  const at = new Date(airDate);
  if (Number.isNaN(at.getTime()) || Number.isNaN(now.getTime())) return false;
  return at.getTime() > now.getTime();
};

/**
 * Contract order (T9.17, extended by T20.1): file wins, then an active download, then a failed
 * queue row, then the monitor flag, and only then the air date splits `ready` from `upcoming`.
 */
export const episodeStatus = (
  hasFile: boolean,
  monitored: boolean,
  match: EpisodeDownloadMatch | null,
  airDate: string | null,
  now: Date,
): EpisodeStatus => {
  if (hasFile) return 'imported';
  if (match?.active === true) return 'downloading';
  if (match !== null && match.item.state === 'failed') return 'failed';
  if (!monitored) return 'untracked';
  return isUpcoming(airDate, now) ? 'upcoming' : 'ready';
};

/** The row's covering download, exactly as the DTO spells it (T20.1). */
const downloadOf = (match: EpisodeDownloadMatch | null): EpisodeDto['download'] =>
  match === null ? null : { queueItemId: match.item.id, state: match.item.state };

/**
 * Episode numbers a release names, keeping only usable ones: `parsed` is opaque JSON, so a string,
 * a null, a fraction, a negative number or `Infinity` is ignored instead of coerced.
 */
const namedNumbers = (release: Release): number[] =>
  parsedEpisodes(release.parsed).filter(isPositiveInteger);

/**
 * A release belongs to the series' season when it names no usable season, or exactly this one.
 * A positive integer of another season is a different cour and must not inflate this list.
 */
const belongsToSeason = (release: Release, season: number): boolean => {
  const named = parsedSeason(release.parsed);
  return named === null || !isPositiveInteger(named) || named === season;
};

/**
 * `true` when AniList answered a usable episode count for the season, i.e. when that count — not the
 * airing schedule, not a release — decides where the list stops.
 */
export const hasKnownTotal = (episodesTotal: number | null): episodesTotal is number =>
  episodesTotal !== null && isPositiveInteger(episodesTotal);

/** The count the list is built from, `0` meaning "unknown". */
const seasonTotal = (episodesTotal: number | null): number =>
  hasKnownTotal(episodesTotal) ? episodesTotal : 0;

const numericMax = (values: readonly number[], fallback = 0): number =>
  values.reduce((max, value) => (value > max ? value : max), fallback);

/** AniList status that can still produce a future episode (T10.1); no other one extends a season. */
const RELEASING = 'RELEASING';

/**
 * The last episode a season without a known count is still known to be going to have: the highest
 * number the airing schedule names, and the announced next episode. `0` when nothing is known, so
 * the season keeps the numbers it already had.
 */
const announcedMax = (
  airDates: Record<number, string>,
  nextEpisodeNumber: number | null | undefined,
): number => {
  let highest = 0;
  for (const key of Object.keys(airDates)) {
    const number = Number(key);
    if (isPositiveInteger(number) && number > highest) highest = number;
  }
  if (
    nextEpisodeNumber !== null &&
    nextEpisodeNumber !== undefined &&
    isPositiveInteger(nextEpisodeNumber) &&
    nextEpisodeNumber > highest
  ) {
    highest = nextEpisodeNumber;
  }
  return highest;
};

const syntheticRow = (
  context: EpisodeListContext,
  number: number,
  match: EpisodeDownloadMatch | null,
  now: Date,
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
    file: null,
    status: episodeStatus(false, context.monitored, match, airDate, now),
    download: downloadOf(match),
    pack: match?.pack ?? null,
    synthetic: true,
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
  const seriesContext: EpisodeListContext = {
    seriesId: context.seriesId,
    monitored: context.monitored,
    season: isPositiveInteger(context.season) ? context.season : 1,
    airDates: context.airDates ?? {},
    airingStatus: context.airingStatus ?? null,
    nextEpisodeNumber: context.nextEpisodeNumber ?? null,
    downloads: context.downloads ?? [],
    now: context.now,
  };
  const season = seriesContext.season;
  const airDates = seriesContext.airDates ?? {};
  // Parsed once for the whole list (T20.1); an absent/invalid `now` stays Invalid Date and every
  // `isUpcoming` answers `false`, so the rows are `ready` instead of throwing.
  const now = new Date(seriesContext.now ?? '');

  const persisted = new Map<number, Episode>();
  for (const row of rows) {
    if (row.season !== season) continue;
    persisted.set(row.number, row);
  }

  const named = new Set<number>();
  for (const release of releases) {
    if (!belongsToSeason(release, season)) continue;
    for (const number of namedNumbers(release)) named.add(number);
  }

  // A usable AniList total bounds the season: a release naming more than that cannot add an
  // episode of this season. Without one, release numbers keep extending the list as before — and,
  // while the series is still releasing, so does the airing schedule: the episode it is about to
  // have belongs on the list before it airs, or nothing can report it as owed when it does.
  const total = seasonTotal(episodesTotal);
  const namedMax = numericMax([numericMax([...persisted.keys()]), numericMax([...named])], 0);
  const announced =
    total === 0 && seriesContext.airingStatus === RELEASING
      ? announcedMax(airDates, seriesContext.nextEpisodeNumber)
      : 0;
  const upperBound = total > 0 ? total : numericMax([namedMax, announced], 0);

  const expected = new Set<number>(persisted.keys());
  for (let number = 1; number <= upperBound; number += 1) expected.add(number);

  return [...expected]
    .sort((left, right) => left - right)
    .map((number) => {
      const match = findEpisodeDownload(seriesContext.downloads ?? [], season, number);
      const row = persisted.get(number);
      if (row === undefined) return syntheticRow(seriesContext, number, match, now);

      // The same air date the mapper will answer, so `upcoming` is read against the date the user
      // sees — persisted row first, then AniList, then the release behind the download (T20.1).
      const airDate = row.airDate ?? airDates[number] ?? match?.publishedAt ?? null;
      return toEpisodeDto(row, {
        airDates,
        publishedAt: match?.publishedAt ?? null,
        status: episodeStatus(row.hasFile, row.monitored, match, airDate, now),
        download: downloadOf(match),
        pack: match?.pack ?? null,
      });
    });
};
