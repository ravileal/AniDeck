import type { QueueItem, QueuePhase } from '../db/types.js';
import { queuePhaseOf } from '../db/types.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { magnetForRelease } from './watch.magnet.js';

/**
 * The facts a `resume` answer needs (T71): the torrent key, the phase the screen reads, the magnet
 * the player gets and whether the preparation must claim the row.
 *
 * Pure and separate from the request so the optional-chain rules — `episode.download` can be absent
 * on a synthetic row, the queue row can be gone — are stated once and read without the service's
 * branching.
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

/** The phase the answer carries: the row's own when known, else derived from state and preparation. */
const phaseOf = (episode: EpisodeDto, row: QueueItem | null): QueuePhase =>
  episode.download?.phase ??
  queuePhaseOf(episode.download?.state ?? 'queued', row?.prepareState ?? null);

export const resumeFactsOf = (episode: EpisodeDto, row: QueueItem | null): ResumeFacts => {
  const infoHash = infoHashOf(episode, row);
  const phase = phaseOf(episode, row);
  const title = episode.title ?? '';
  const built = magnetForRelease({
    magnet: row?.magnet ?? null,
    infoHash,
    title,
    guid: null,
  });
  return {
    infoHash,
    phase,
    magnet: built?.magnet ?? null,
    reason: episode.download?.prepareError ?? null,
    claim: phase !== 'downloading',
  };
};
