import { isGrabActiveState } from '@ravileal/anime-tracker-domain';
import type { QueueItem, QueuePhase } from '../db/types.js';
import { queuePhaseOf } from '../db/types.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { magnetForRelease } from './watch.magnet.js';

/** The stamp lives on the row, not the episode payload: a removed torrent must never be resumed. */
export const isResumableDownload = (episode: EpisodeDto, row: QueueItem | null): row is QueueItem =>
  [row !== null, isGrabActiveState(episode.download?.state), row?.downloadRemovedAt == null].every(
    Boolean,
  );

/**
 * The facts a `resume` answer needs (T71): torrent key, phase, magnet and whether to claim the row.
 * Pure over the episode DTO and the row so the optional-chain rules are stated in one place.
 */
export interface ResumeFacts {
  readonly infoHash: string | null;
  readonly phase: QueuePhase;
  readonly magnet: string | null;
  /** Why the last preparation failed, when it did. */
  readonly reason: string | null;
  /** A row that was never prepared (or failed) goes back to `preparing`; one the player accepted keeps its phase. */
  readonly claim: boolean;
}

/** The torrent key the row and the episode agree on, episode first. */
const infoHashOf = (episode: EpisodeDto, row: QueueItem | null): string | null =>
  episode.download?.infoHash ?? row?.infoHash ?? null;

/** The DTO's phase wins; only an api that predates it derives one from state and preparation. */
const phaseOf = (episode: EpisodeDto, row: QueueItem | null): QueuePhase =>
  episode.download?.phase ??
  queuePhaseOf(episode.download?.state ?? 'queued', row?.prepareState ?? null);

export const resumeFactsOf = (episode: EpisodeDto, row: QueueItem | null): ResumeFacts => {
  const infoHash = infoHashOf(episode, row);
  const phase = phaseOf(episode, row);
  const title = episode.title ?? '';
  const built = magnetForRelease({ magnet: row?.magnet ?? null, infoHash, title, guid: null });
  return {
    infoHash,
    phase,
    magnet: built?.magnet ?? null,
    reason: episode.download?.prepareError ?? null,
    claim: phase !== 'downloading',
  };
};
