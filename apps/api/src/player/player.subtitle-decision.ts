import type { Logger } from '@nestjs/common';
import type { PlaybackSubtitleDto } from './dto/playback.dto.js';
import { playerUnreachable } from './player.errors.js';
import { PlayerNotReadyError, PlayerUnknownTorrentError } from './player.port.js';
import type { PlayerPort, PlayerSubtitleInfo, TranslationDispatcherPort } from './player.port.js';
import type { PlaybackTarget } from './player.target.js';
import {
  chosenTrack,
  isTranslationDone,
  noSubtitle,
  translatedTrack,
  translationRevision,
  translationTerminal,
} from './player.subtitles.js';

interface SubtitleDeps {
  player: PlayerPort;
  translation: TranslationDispatcherPort;
  logger: Logger;
}

/**
 * The subtitle decision: what to play, and what to ask for when there is nothing to play.
 *
 * Exactly three outcomes, in this order:
 *
 * 1. the player's own probe says the file carries a pt-BR track → `{state:'ptbr',source:'embedded'}`;
 * 2. no embedded track, but `queue_item_translations` already holds a successful delivery for the
 *    row → `{state:'ptbr',source:'translated'}` and the player is not asked again;
 * 3. neither → `{state:'live'}`: the api switches live translation on for that (hash, index) and, in
 *    parallel, asks the permanent path (the translator, through `media.imported`) to translate the
 *    library file so the next play already has a track. Neither half can fail the playback; both
 *    halves report through `reason`.
 *
 * T41: with a PT-BR track in the file the verdict is final — `translated:false`, the track named by
 * ordinal/lang and **no** translation request of either kind. That is the tracker's own negative
 * rule: it no longer depends on the player or the translator to notice that translating on top of a
 * Portuguese track is wrong.
 */
export class SubtitleDecision {
  constructor(private readonly deps: SubtitleDeps) {}

  /** The three-way decision; never throws for a refused live translation. */
  async decide(
    hash: string,
    fileIndex: number,
    target: PlaybackTarget,
    notes: string[],
  ): Promise<PlaybackSubtitleDto> {
    let info: PlayerSubtitleInfo;
    try {
      info = await this.deps.player.subtitleInfo(hash, fileIndex);
    } catch (error) {
      if (error instanceof PlayerNotReadyError) {
        // The file is still being fetched: no track is knowable yet, and none is promised.
        notes.push('subtitle_pending');
        return noSubtitle();
      }
      if (error instanceof PlayerUnknownTorrentError) {
        // The pair vanished between the list and the probe: no subtitle is knowable, playback stands.
        notes.push('file_unknown');
        return noSubtitle();
      }
      throw playerUnreachable(this.deps.logger, 'subtitle-info', error);
    }

    if (info.ptbr) {
      return {
        state: 'ptbr',
        source: 'embedded',
        translated: false,
        track: chosenTrack(info, 'embedded'),
      };
    }

    const terminal = translationTerminal(target.translation);
    if (terminal === 'no_translatable_subtitle') {
      notes.push('no_translatable_subtitle');
      return noSubtitle();
    }
    if (terminal === 'has_pt') {
      notes.push('portuguese_track_present');
      return noSubtitle();
    }

    if (isTranslationDone(target.translation)) {
      return {
        state: 'ptbr',
        source: 'translated',
        translated: true,
        track: translatedTrack(),
      };
    }

    const live = await this.deps.player.enableLiveTranslation(hash, fileIndex);
    if (live === null) notes.push('live_translation_unavailable');

    const note = await this.requestPermanent(target);
    if (note !== null) notes.push(note);

    return {
      state: live === null ? 'none' : 'live',
      source: 'none',
      // A refused live pair leaves nothing translated now; the permanent request may still land
      // later, but this answer does not promise a track it cannot serve.
      translated: live !== null,
      track: null,
    };
  }

  /**
   * The background half: ask the translator, through the hub, to translate the library file so the
   * next play has a stored track. A still-downloading episode has no library file to name yet, which
   * is a note (`translation_pending_import`), not a failure.
   */
  private async requestPermanent(target: PlaybackTarget): Promise<string | null> {
    const episode = this.translatableEpisode(target);
    if (episode === null) return 'translation_pending_import';

    const accepted = await this.deps.translation.request({
      downloadId: target.row.id,
      seriesId: target.row.seriesId,
      season: target.episode?.season ?? target.row.season,
      episode,
      path: target.libraryPath ?? '',
      title: target.episode?.title ?? '',
      revision: translationRevision(target.translation),
    });
    if (accepted) return null;

    this.deps.logger.warn(`permanent translation could not be requested for ${target.libraryPath}`);
    return 'translation_request_failed';
  }

  /** The episode number a permanent translation can be asked for, or `null` with no file to name. */
  private translatableEpisode(target: PlaybackTarget): number | null {
    if (target.libraryPath === null || target.libraryPath === '') return null;
    const episode = target.episode?.number ?? target.row.episodes.at(0);
    return episode === undefined ? null : episode;
  }
}
