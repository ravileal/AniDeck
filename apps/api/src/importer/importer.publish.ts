import { Inject, Injectable, Logger } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import type { QueueItem, Series } from '../db/types.js';

/**
 * A library file this import produced, kept together with the episode it belongs to so the
 * `media.imported` event can name the exact episode instead of guessing from `paths[0]`.
 */
export interface ImportedFile {
  readonly path: string;
  readonly episodeNumber: number;
}

/** `media.imported` payload from docs/contracts.md §Hub event payloads. */
export interface MediaImportedPayload {
  event: 'Download';
  title: string;
  series_id: number;
  season: number;
  episodes: number[];
  path: string;
  download_id: string;
}

/**
 * `media.imported`, one event per placed file (T6.2, T47).
 *
 * Best effort by contract: the DB is already durable, so a hub outage is a log line and nothing
 * else — an import that wrote its rows must not be reported as failed because the event queue was
 * down. Two details make the event usable downstream: every file of a pack is published (a
 * subscriber that only reads `path` must still receive each one), and the idempotency key carries
 * the episode number, because a shared key would make the hub drop all but one event.
 */
@Injectable()
export class ImportPublisher {
  private readonly logger = new Logger(ImportPublisher.name);

  constructor(@Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort) {}

  async publish(series: Series, item: QueueItem, imported: readonly ImportedFile[]): Promise<void> {
    const ordered = [...imported].sort((left, right) => left.episodeNumber - right.episodeNumber);

    for (const file of ordered) {
      const payload: MediaImportedPayload = {
        event: 'Download',
        title: series.titleRomaji,
        series_id: series.id,
        season: item.season,
        episodes: [file.episodeNumber],
        path: file.path,
        download_id: item.id,
      };

      try {
        await this.publisher.publish('media.imported', payload, {
          idempotencyKey: `import:${item.id}:${file.episodeNumber}`,
        });
      } catch (error) {
        // One failed file must not swallow the rest of the pack.
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `could not publish media.imported for ${item.id} episode ${file.episodeNumber}: ${message}`,
        );
      }
    }
  }
}
