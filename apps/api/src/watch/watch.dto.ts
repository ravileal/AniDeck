import type { QueuePhase } from '../db/types.js';
import type { PlaybackDto } from '../player/dto/playback.dto.js';

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` (T37 F5, reworked by T71).
 *
 * `state` is the queue row's **phase** at answer time, in the same vocabulary the queue stream and
 * the episode payload use: `preparing` while the player is accepting the torrent, `downloading`
 * once it carries it, then `importing`/`imported`, or `failed` with `reason` as the why.
 *
 * `playback` is the **same** shape `GET /api/v1/episodes/:id/playback` answers, field for field —
 * but it is `null` whenever the route did not wait for the player (the whole point of T71). The
 * screen reads `/playback` when the phase says the torrent is ready, instead of blocking the
 * submission on it.
 *
 * `queueItemId` is the queue row the episode belongs to: the one just created, the one already in
 * flight, or the imported row behind the library file. It is a string because queue rows are keyed
 * by UUID everywhere else in this api (and in every hub event), and it is `null` only when the
 * episode plays from a library file no queue row produced.
 */
export interface WatchEpisodeDto {
  queueItemId: string | null;
  state: QueuePhase;
  playback: PlaybackDto | null;
  /** Why the preparation failed (`player_unavailable`, `magnet_unavailable`), when it did. */
  reason?: string | null;
}
