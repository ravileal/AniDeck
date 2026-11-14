import type { PlaybackDto } from '../player/dto/playback.dto.js';

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` (T37 F5,
 * `/tmp/t37-f5-contract.md` §Assistir enquanto baixa).
 *
 * `playback` is the **same** shape `GET /api/v1/episodes/:id/playback` answers, field for field —
 * the screen hands it straight to the player, whether the call queued a download (202) or found the
 * episode already playable (200).
 *
 * `queueItemId` is the queue row the episode belongs to: the one just created, the one already in
 * flight, or the imported row behind the library file. It is a string because queue rows are keyed
 * by UUID everywhere else in this api (and in every hub event), and it is `null` only when the
 * episode plays from a library file no queue row produced.
 */
export interface WatchEpisodeDto {
  queueItemId: string | null;
  playback: PlaybackDto;
}
