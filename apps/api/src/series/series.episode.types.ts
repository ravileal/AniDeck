import type { QueueItemWithContext } from '../db/types.js';
import type { PlayerFileVerdict } from '../player/player.port.js';
import type { EpisodePackDto } from './series.dto.js';

/**
 * The vocabulary of the episode list (T9.10, T9.17, T20.1, T47).
 *
 * Split out of `series.episodes.ts` so the builder, the download matcher and the status rules can
 * share one definition without importing each other. Nothing here computes: the types describe the
 * facts the builder receives, and `DOWNLOADING_QUEUE_STATES` is the one constant they all read.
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
