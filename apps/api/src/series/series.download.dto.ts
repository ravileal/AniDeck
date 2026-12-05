import type { QueuePhase, QueueState, ReleaseVerdict } from '../db/types.js';
import type { EpisodeFileDto } from './series.episode.dto.js';

/**
 * `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17) — the queue row that
 * covers an episode, as the contract pins it.
 *
 * Split out of `series.dto.ts`, which re-exports it: the fields are untouched, only their home
 * moved next to the episode shapes they answer for.
 */

/** The release provenance of a queue row; `null` when `release_id` was nulled (T9.17). */
export interface EpisodeDownloadTorrentDto {
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no count (T23.1). */
  seeders: number | null;
  category: string | null;
  /** The feed's release date, ISO-8601 UTC, or `null` for an older row. */
  publishedAt: string | null;
  score: number;
  verdict: ReleaseVerdict;
}

/** One entry of the covering download's transition history. */
export interface EpisodeDownloadTransitionDto {
  from: QueueState | null;
  to: QueueState;
  at: string;
}

/**
 * `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17).
 *
 * A read of the queue row that covers the episode — the newest active one, else the newest in any
 * state so an imported episode still shows the torrent that produced the file.
 */
export interface EpisodeDownloadDto {
  queueItemId: string;
  state: QueueState;
  /** The row's phase (T71): `preparing` while the player accepts the torrent, then `downloading`. */
  phase: QueuePhase;
  /** Why the preparation failed (`player_unavailable`, …), or `null`. */
  prepareError: string | null;
  /** ISO-8601 UTC when the user jumped this download to the front; `null` otherwise. */
  jumpedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** `episodes.length > 1`. */
  pack: boolean;
  season: number;
  episodes: number[];
  torrent: EpisodeDownloadTorrentDto | null;
  transitions: EpisodeDownloadTransitionDto[];
  file: EpisodeFileDto | null;
}
