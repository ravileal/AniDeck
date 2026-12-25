import { Inject, Injectable, Logger } from '@nestjs/common';
import { TranslationService } from '../translation/translation.service.js';
import type { TranslationDispatcherPort, TranslationRequest } from './player.port.js';

/**
 * Permanent translation request through the AniDeck translation control plane (Task 3).
 *
 * Playback no longer republishes `media.imported`: the dispatcher only delegates to
 * `TranslationService.requestForPlayback`, which computes the file fingerprint and queues or
 * prioritizes the job in `translation_jobs`. Best effort by contract: a refused request answers
 * `false` and the playback route turns that into `translation_request_failed` instead of failing
 * the playback.
 */
@Injectable()
export class QueueTranslationDispatcher implements TranslationDispatcherPort {
  private readonly logger = new Logger(QueueTranslationDispatcher.name);

  constructor(@Inject(TranslationService) private readonly translation: TranslationService) {}

  async request(request: TranslationRequest): Promise<boolean> {
    try {
      return await this.translation.requestForPlayback(request);
    } catch (error) {
      this.logger.warn(
        `could not request translation for ${request.path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
