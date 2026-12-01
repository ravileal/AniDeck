import { coversEpisode, episodesNamedBy, isPackRelease } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import type { EpisodeDto } from '../series/series.dto.js';

/**
 * The pure decisions of `POST /api/v1/series/:id/download-all` (task T9.18).
 *
 * Split out of `download-all.service.ts` so the fan-out rule is a function instead of the middle of
 * an 86-line method: which episodes are missing, which ones a claimed pack also covers, what
 * episode list a pack claim records, how a refusal is remembered, and how the answer is counted.
 * No I/O and no Nest — the service reads the rows and calls the grab; everything here is decided
 * from what it already holds.
 */

/** One episode the call could not queue, with the stable reason the web toast counts. */
export interface DownloadAllFailureDto {
  episode: number;
  /** `no_release` | `release_blocked` | `grab_failed`. */
  reason: string;
}

/**
 * Answer of `POST /api/v1/series/:id/download-all`.
 *
 * A command that reports what it did, not a created resource: `queued` is the number of episodes
 * this call put in the queue, `skipped` the ones that already had a file, were already in flight or
 * belong to an unmonitored series, and `failed` names every episode it could not queue.
 */
export interface DownloadAllResultDto {
  seriesId: number;
  queued: number;
  skipped: number;
  /** Episode numbers queued by this call, ascending. */
  episodes: number[];
  failed: DownloadAllFailureDto[];
}

/** What one call has done so far: queued episodes, failures, and releases already refused. */
export interface FanoutState {
  /** Episode numbers this call already put in the queue, one or many per grab. */
  readonly queued: Set<number>;
  /** `episode → reason` for the episodes a grab could not cover; last reason wins. */
  readonly failed: Map<number, string>;
  /** `releaseId → reason` for the releases already tried and refused, so a pack is asked once. */
  readonly attempted: Map<number, string>;
}

export const createFanoutState = (): FanoutState => ({
  queued: new Set<number>(),
  failed: new Map<number, string>(),
  attempted: new Map<number, string>(),
});

/** Ascending by episode number — the order every grab and every answer follows. */
export const sortByNumber = <Row extends { number: number }>(rows: readonly Row[]): Row[] =>
  [...rows].sort((left, right) => left.number - right.number);

/**
 * The episodes this call may still queue: monitored (T45 — an unmonitored episode of a monitored
 * series is skipped, which is what makes the row icon mean something), without a file, and not
 * already in flight.
 */
export const selectMissing = (
  ordered: readonly EpisodeDto[],
  inFlight: ReadonlySet<number>,
): EpisodeDto[] =>
  ordered.filter(
    (episode) => episode.monitored && !episode.hasFile && !inFlight.has(episode.number),
  );

/**
 * The missing episodes that come after `first` and that this pack carries without an earlier grab
 * already covering them, ascending because `missing` is.
 */
export const episodesCarriedAfter = (
  release: SelectableRelease,
  missing: readonly { number: number }[],
  queued: ReadonlySet<number>,
  first: number,
): number[] =>
  missing
    .filter(
      (episode) =>
        episode.number > first &&
        !queued.has(episode.number) &&
        coversEpisode(release, episode.number),
    )
    .map((episode) => episode.number);

/**
 * The episodes one claim is asked for: a pack carries `first` plus every later missing episode it
 * covers; a single-episode release covers exactly the episode that selected it.
 */
export const coverageFor = (
  release: SelectableRelease,
  missing: readonly { number: number }[],
  queued: ReadonlySet<number>,
  first: number,
): number[] =>
  isPackRelease(release)
    ? [first, ...episodesCarriedAfter(release, missing, queued, first)]
    : [first];

/**
 * Episode list a pack claim records on the queue row: the numbers the release itself names plus the
 * ones this call needed, deduplicated and ascending like every other episode list the api stores.
 *
 * The release's own numbers are kept because the queue row must describe the torrent the importer
 * will see — its parsed-episode fallback aligns files and numbers by position, so a subset would
 * break that alignment. `needed` only adds anything for an unnumbered pack, which would otherwise
 * store an empty list and leave the row unable to say what it covers.
 */
export const claimEpisodes = (release: SelectableRelease, needed: readonly number[]): number[] =>
  [...new Set([...episodesNamedBy(release), ...needed])].sort((left, right) => left - right);

/** Records the reason for each episode a grab did not cover. Last write wins. */
export const recordFailure = (
  failed: Map<number, string>,
  episodes: readonly number[],
  reason: string,
): void => {
  for (const episode of episodes) failed.set(episode, reason);
};

/** Marks every episode of a successful claim as queued, clearing any earlier failure. */
export const recordQueued = (state: FanoutState, coverage: readonly number[]): void => {
  for (const number of coverage) {
    state.queued.add(number);
    state.failed.delete(number);
  }
};

/** The command's answer, with both lists ascending. */
export const toResult = (
  seriesId: number,
  ordered: readonly EpisodeDto[],
  missing: readonly EpisodeDto[],
  state: FanoutState,
): DownloadAllResultDto => {
  const episodes = [...state.queued].sort((left, right) => left - right);
  return {
    seriesId,
    queued: episodes.length,
    skipped: ordered.length - missing.length,
    episodes,
    failed: [...state.failed.entries()]
      .sort(([left], [right]) => left - right)
      .map(([episode, reason]) => ({ episode, reason })),
  };
};
