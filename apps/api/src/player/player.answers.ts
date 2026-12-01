import type { PlaybackDto } from './dto/playback.dto.js';
import { noSubtitle } from './player.subtitles.js';
import type { PlayerUrls } from './player.urls.js';

/**
 * The `PlaybackDto` builders that do not touch the player.
 *
 * Three answers share one shape: the `mode:"none"` base (nothing playable), its `unplayable` flavour
 * with the reason, and the `mode:"live"` answer for a torrent the player accepted but cannot name a
 * file of yet. Keeping them together is what stops the per-route answers from drifting.
 */
export class PlaybackAnswers {
  constructor(
    private readonly urls: PlayerUrls,
    private readonly playerToken: string,
  ) {}

  /**
   * `mode:"none"` with nothing playable.
   *
   * T47: an unplayable answer is `enabled:false`. The flag means "there is a verified HLS url to
   * open", and the web hides the player on it — which is what removes the black player with a
   * "download parado" caption from the screen.
   */
  base(
    mode: 'none',
    hash: string | null,
    fileIndex: number | null,
    title: string | null,
    origin?: string,
  ): PlaybackDto {
    return {
      enabled: false,
      mode,
      hash,
      file_index: fileIndex,
      title: title ?? '',
      hls_url: null,
      subtitle: noSubtitle(),
      playerUrl: this.urls.public(origin),
      playerBaseUrl: this.urls.publicBase(origin),
      playerToken: this.playerToken,
    };
  }

  /**
   * `mode:"none"` answer: nothing playable, one reason, no subtitle claim.
   *
   * `hash` is named when the torrent is known but unusable right now (a player that cannot be
   * reached still has a torrent identity in the answer, so the screen can retry on the same one).
   */
  unplayable(
    reason: string,
    title: string | null,
    origin?: string,
    hash: string | null = null,
  ): PlaybackDto {
    return { ...this.base('none', hash, null, title, origin), reason };
  }

  /**
   * `mode:"live"` for a torrent the player has accepted but cannot name a file of yet.
   *
   * The deep link and the HLS URL are the two things the screen needs to open on "Aguardando
   * dados": index `0` is the contract's own first file (the proof route is
   * `/hls/<hash>/0/index.m3u8`), and it is the index the player serves as soon as metadata lands.
   * No subtitle claim is made — there is nothing to probe until the file exists.
   */
  awaitingData(hash: string, fileIndex: number, title: string, origin?: string): PlaybackDto {
    const hls = this.urls.hls(hash, fileIndex, origin);
    return {
      enabled: hls !== null,
      mode: 'live',
      hash,
      file_index: fileIndex,
      title,
      hls_url: hls,
      subtitle: noSubtitle(),
      playerUrl: this.urls.public(origin),
      playerBaseUrl: this.urls.publicBase(origin),
      playerToken: this.playerToken,
      reason: 'awaiting_data',
    };
  }
}
