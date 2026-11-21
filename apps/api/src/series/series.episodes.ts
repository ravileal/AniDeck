import type { Episode, QueueItemWithContext, Release } from '../db/types.js';
import { queuePhaseOf } from '../db/types.js';
import type { PlayerFileVerdict } from '../player/player.port.js';
import { parsedEpisodes, parsedSeason } from '../releases/releases.coverage.js';
import { isAired } from './series.airing.js';
import type { EpisodeDto, EpisodePackDto, EpisodePlayerDto, EpisodeStatus } from './series.dto.js';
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
   * T47: the last player verdict of each episode's library file, by episode number. The builder is
   * pure and never talks to the player; the caller that owns the verdict store passes it in. A
   * number that is absent was never judged (or the stack has no player), which is not a failure.
   */
  playerVerdicts?: ReadonlyMap<number, PlayerFileVerdict>;
  /**
   * The clock the `upcoming`/`ready` split is read against, ISO-8601 (T20.1). The module never
   * reads a clock itself; a missing or invalid value makes `isUpcoming` answer `false`.
   */
  now?: string;
}

/**
 * States that mean "a download is working on this episode" (T9.17, T40).
 *
 * `queued` is in on purpose: a grab whose hub is not answering stays `queued` for as long as the
 * publish retries, and leaving it out made `findEpisodeDownload` fall back to "the newest row in any
 * state" — an old failed row behind the episode, which the TV then read as an instant failure with
 * no download at all. A row queued for this episode is a download in flight.
 */
export const DOWNLOADING_QUEUE_STATES = [
  'queued',
  'published',
  'downloading',
  'importing',
] as const;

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
 * The T47 state of one episode: `no_file` (nothing on disk), `player_unavailable` (the file is in
 * place but the last probe says the player could not open it) or `ready` (in place and either
 * verified or never judged).
 *
 * `file_missing` is the one reason that describes the *file*, not the player: the probe proved the
 * path is not a regular file any more, so the row is `no_file` and not a player problem.
 */
export const playerStateOf = (
  hasFile: boolean,
  verdict: PlayerFileVerdict | null | undefined,
): EpisodePlayerDto => {
  if (!hasFile) return { state: 'no_file', reason: null };
  if (verdict !== null && verdict !== undefined && !verdict.ok) {
    return verdict.reason === 'file_missing'
      ? { state: 'no_file', reason: 'file_missing' }
      : { state: 'player_unavailable', reason: verdict.reason };
  }
  return { state: 'ready', reason: null };
};

/**
 * Contract order (T9.17, extended by T20.1, T23.2 and T47): file wins, then an active download, then
 * a failed queue row, then the monitor flag, and only then the air date splits `ready` from
 * `upcoming`.
 *
 * `unaired` is the caller's fact that the episode has not aired yet — its number is at or beyond
 * the announced next episode of a releasing season (T23.2). It answers `upcoming` even with no date
 * at all: a schedule that ran out is not an episode that already aired, so the deadline branch
 * belongs to the episodes whose air date is genuinely unknown.
 *
 * `player` is the T47 verdict: a file in place whose player probe failed is a **preparation
 * failure**, not `imported`, so the row can never be painted "pronto" over a file the player cannot
 * open.
 */
export const episodeStatus = (
  hasFile: boolean,
  monitored: boolean,
  match: EpisodeDownloadMatch | null,
  airDate: string | null,
  now: Date,
  unaired = false,
  player: EpisodePlayerDto | null = null,
): EpisodeStatus => {
  if (hasFile) return player?.state === 'player_unavailable' ? 'failed' : 'imported';
  if (match?.active === true) return 'downloading';
  if (match !== null && match.item.state === 'failed') return 'failed';
  if (!monitored) return 'untracked';
  if (unaired) return 'upcoming';
  return isUpcoming(airDate, now) ? 'upcoming' : 'ready';
};

/** The row's covering download, exactly as the DTO spells it (T20.1). */
const downloadOf = (match: EpisodeDownloadMatch | null): EpisodeDto['download'] =>
  match === null
    ? null
    : {
        queueItemId: match.item.id,
        state: match.item.state,
        infoHash: match.item.infoHash,
        // T71: the phase travels with the episode, so the screens hold their loading on the same
        // fact the queue stream pushes instead of inferring it from the pipeline state.
        phase: queuePhaseOf(match.item.state, match.item.prepareState ?? null),
        prepareError: match.item.prepareError ?? null,
      };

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

/** A day in milliseconds: the unit the cadence and the offset below are expressed in. */
const DAY_MS = 86_400_000;

/**
 * Cadence a schedule falls back to when it carries nothing to measure: a single dated episode, a
 * pair of identical dates, or dates going backwards. Never `0` — a projection that does not move
 * would put every future episode on the same day.
 */
const DEFAULT_CADENCE_DAYS = 7;

/** One episode AniList dated, in epoch milliseconds, ordered by episode number. */
interface DatedEpisode {
  number: number;
  time: number;
}

/** The usable entries of a schedule: a positive number key and a parseable date value. */
const datedEpisodes = (airDates: Record<number, string>): DatedEpisode[] => {
  const dated: DatedEpisode[] = [];
  for (const [key, value] of Object.entries(airDates)) {
    const number = Number(key);
    if (!isPositiveInteger(number)) continue;
    const time = new Date(value).getTime();
    if (Number.isNaN(time)) continue;
    dated.push({ number, time });
  }
  return dated.sort((left, right) => left.number - right.number);
};

/**
 * Median gap between consecutive dated episodes, in days. The median — not the mean — is what keeps
 * a break in the schedule (a skipped week, a recap) from stretching every projected date: one wild
 * gap moves the mean and not the median.
 */
const cadenceDays = (dated: readonly DatedEpisode[]): number => {
  const gaps: number[] = [];
  for (let index = 1; index < dated.length; index += 1) {
    const previous = dated[index - 1];
    const current = dated[index];
    if (previous === undefined || current === undefined) continue;
    const gap = (current.time - previous.time) / DAY_MS;
    // A repeated, backwards or unreadable pair says nothing about the cadence.
    if (Number.isFinite(gap) && gap > 0) gaps.push(gap);
  }
  if (gaps.length === 0) return DEFAULT_CADENCE_DAYS;

  const sorted = [...gaps].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) return DEFAULT_CADENCE_DAYS;
  const lower = sorted[middle - 1] ?? upper;
  const median = sorted.length % 2 === 1 ? upper : (lower + upper) / 2;
  return Number.isFinite(median) && median > 0 ? median : DEFAULT_CADENCE_DAYS;
};

/**
 * The schedule with a date filled in for every episode the season has not aired yet (T23.2).
 *
 * AniList dates the episodes it knows and stops: Tokyo Revengers S4 answers twelve dates for
 * thirteen episodes, so the last row had no date at all and `episodeStatus` answered `ready` — the
 * screen offered to download an episode that does not exist yet. The projection is the same fact
 * the sweep already trusts ("nothing at or beyond `nextEpisodeNumber` has aired") applied to the
 * schedule: each remaining episode sits one cadence after the previous one.
 *
 * Pure by contract: no clock and no I/O, so the tests pin the output and the caller keeps passing
 * the schedule it read. It acts only on a `RELEASING` season with an announced next episode and a
 * bounded list — a `FINISHED`, `CANCELLED` or unknown series has no future to project.
 *
 * The anchor is the highest dated episode below `nextEpisodeNumber`: episodes already above it are
 * dated by AniList itself, and a season with no dated episode before the cutoff has nothing to
 * measure a cadence on. A dated episode always wins — nothing in `airDates` is overwritten — and the
 * returned record carries both the original dates and the projected ones.
 */
export const projectAirDates = (
  airDates: Record<number, string>,
  nextEpisodeNumber: number | null | undefined,
  airingStatus: string | null | undefined,
  upperBound: number | null | undefined,
): Record<number, string> => {
  const unchanged = { ...airDates };
  if (airingStatus !== RELEASING) return unchanged;
  if (
    nextEpisodeNumber === null ||
    nextEpisodeNumber === undefined ||
    !isPositiveInteger(nextEpisodeNumber)
  ) {
    return unchanged;
  }
  if (upperBound === null || upperBound === undefined || !isPositiveInteger(upperBound)) {
    return unchanged;
  }

  const dated = datedEpisodes(airDates);
  const anchor = dated.filter((episode) => episode.number < nextEpisodeNumber).at(-1);
  if (anchor === undefined) return unchanged;

  const cadence = cadenceDays(dated);
  const known = new Set(dated.map((episode) => episode.number));
  const projected: Record<number, string> = { ...airDates };
  for (let number = nextEpisodeNumber; number <= upperBound; number += 1) {
    if (known.has(number)) continue;
    const offset = cadence * (number - anchor.number);
    projected[number] = new Date(anchor.time + offset * DAY_MS).toISOString();
  }
  return projected;
};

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
    status: episodeStatus(false, context.monitored, match, airDate, now, unaired),
    // T26.1: an announced episode that has not aired yet answers `false`; a row with no date and no
    // anchor also answers `false`, because that is what `isAired` says about an unknown date. A
    // closed series answers `true` for every number (T27), dates or not.
    aired: isAired(
      number,
      airDate,
      {
        nextEpisodeNumber: context.nextEpisodeNumber ?? null,
        airingStatus: context.airingStatus ?? null,
      },
      now,
    ),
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
    playerVerdicts: context.playerVerdicts ?? new Map(),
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

  // The schedule the rows are read against: what AniList dated, plus a projected date for every
  // episode a releasing season still owes (T23.2). Projection never overwrites a known date, so the
  // rows below the cutoff keep exactly the dates they had.
  const schedule = projectAirDates(
    airDates,
    seriesContext.nextEpisodeNumber,
    seriesContext.airingStatus,
    upperBound,
  );
  const listContext: EpisodeListContext = { ...seriesContext, airDates: schedule };
  // Nothing at or beyond the announced next episode has aired (T10.1) — the fact the sweep already
  // trusts. It splits `ready` from `upcoming` on numbers as well as on dates, so a schedule AniList
  // left incomplete cannot offer an unaired episode for download.
  const firstUnaired =
    seriesContext.airingStatus === RELEASING &&
    seriesContext.nextEpisodeNumber !== null &&
    seriesContext.nextEpisodeNumber !== undefined &&
    isPositiveInteger(seriesContext.nextEpisodeNumber)
      ? seriesContext.nextEpisodeNumber
      : null;

  const expected = new Set<number>(persisted.keys());
  for (let number = 1; number <= upperBound; number += 1) expected.add(number);

  return [...expected]
    .sort((left, right) => left - right)
    .map((number) => {
      const unaired = firstUnaired !== null && number >= firstUnaired;
      const match = findEpisodeDownload(listContext.downloads ?? [], season, number);
      const row = persisted.get(number);
      if (row === undefined) return syntheticRow(listContext, number, match, now, unaired);

      // The same air date the mapper will answer, so `upcoming` is read against the date the user
      // sees — persisted row first, then the schedule, then the release behind the download (T20.1).
      const airDate = row.airDate ?? schedule[number] ?? match?.publishedAt ?? null;
      // T47: the player verdict this episode's file got on its last probe (absent when nobody has
      // asked the player yet, which is not a failure).
      const playback = playerStateOf(
        row.hasFile,
        seriesContext.playerVerdicts?.get(number) ?? null,
      );
      return {
        ...toEpisodeDto(row, {
          airDates: schedule,
          publishedAt: match?.publishedAt ?? null,
          status: episodeStatus(row.hasFile, row.monitored, match, airDate, now, unaired, playback),
          aired: isAired(
            number,
            airDate,
            {
              nextEpisodeNumber: seriesContext.nextEpisodeNumber ?? null,
              airingStatus: seriesContext.airingStatus ?? null,
            },
            now,
          ),
          download: downloadOf(match),
          pack: match?.pack ?? null,
        }),
        playback,
      };
    });
};
