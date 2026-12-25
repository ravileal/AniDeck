import { Inject, Injectable, Logger } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { TranslationDispatcherPort, TranslationRequest } from './player.port.js';

/**
 * Permanent translation request, on the path that already exists (task T36 frente B).
 *
 * The translator is a `media.imported` subscriber (`infra/sandbox/events.json`), and that event is
 * the tracker's only way to name a library file to it — there is no `TRANSLATOR_URL` in the api's
 * env table, and adding one would put a second writer in front of the same model. So the playback
 * route republishes `media.imported` for the exact file, with its own idempotency key: a hub that
 * already saw the import delivers this one as a new request (the keys differ), and repeated plays of
 * the same episode collapse into one translation instead of piling up.
 *
 * Best effort by design: the answer is `false` when the hub did not produce an event id, and the
 * playback route turns that into a `reason` instead of an error.
 */
@Injectable()
export class HubTranslationDispatcher implements TranslationDispatcherPort {
  private readonly logger = new Logger(HubTranslationDispatcher.name);

  constructor(@Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort) {}

  async request(request: TranslationRequest): Promise<boolean> {
    try {
      await this.publisher.publish(
        'media.imported',
        {
          event: 'Download' as const,
          title: request.title,
          series_id: request.seriesId,
          season: request.season,
          episodes: [request.episode],
          path: request.path,
          download_id: request.downloadId,
        },
        {
          idempotencyKey: `playback:${request.downloadId}:${request.episode}:${request.revision}`,
        },
      );
      return true;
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
