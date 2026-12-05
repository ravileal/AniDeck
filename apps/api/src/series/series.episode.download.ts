import type { QueueItemWithContext } from '../db/types.js';
import { queuePhaseOf } from '../db/types.js';
import type { EpisodeDto, EpisodePackDto } from './series.dto.js';
import { DOWNLOADING_QUEUE_STATES } from './series.episode.types.js';
import type { EpisodeDownloadMatch } from './series.episode.types.js';

/**
 * The queue row behind an episode (T9.17, T20.1, T71), pure over an already-loaded list of rows: the
 * caller queries once per series, never once per episode. `downloadOf` spells the DTO.
 */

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

/** The row's covering download, exactly as the DTO spells it (T20.1). */
export const downloadOf = (match: EpisodeDownloadMatch | null): EpisodeDto['download'] =>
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
        // T85: the reason the download ended, so the failure modal can print the api's own cause.
        lastError: match.item.lastError ?? null,
        jumpedAt: match.item.jumpedAt ?? null,
      };
