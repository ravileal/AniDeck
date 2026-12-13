/**
 * The "add an episode to a live pack" flow (T19.3).
 *
 * A second grab of the same live pack **adds** an episode instead of returning a row that never
 * learns about it. Only an explicit `episodes` can extend: a season grab is still answered as-is,
 * and a request that names nothing new writes nothing and publishes nothing.
 */
import { normaliseInfoHash } from '@ravileal/anideck-domain';
import type { AppTopic, PublishResult } from '@ravileal/anideck-event-hub';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem, Release } from '../db/types.js';
import type { DownloadEpisodesSelectedPayload } from './dto/grab.events.js';
import type { GrabOutcome } from './grab.helpers.js';
import { HUB_UNAVAILABLE, sortedUnique } from './grab.helpers.js';

/** The collaborators the extend flow needs from `GrabService`. */
export interface ExtendDeps {
  readonly queue: QueueRepository;
  readonly publish: <T>(
    topic: AppTopic,
    payload: T,
    idempotencyKey: string,
  ) => Promise<PublishResult>;
  readonly outcome: (
    item: QueueItem,
    release: Release,
    seriesTitle: string,
    created: boolean,
  ) => Promise<GrabOutcome>;
}

/**
 * A second grab of the same live pack **adds** an episode instead of returning a row that never
 * learns about it (T19.3). Only an explicit `episodes` can extend: a season grab is still answered
 * as-is, and a request that names nothing new writes nothing and publishes nothing.
 */
export const extendActiveGrab = async (
  deps: ExtendDeps,
  existing: QueueItem,
  release: Release,
  seriesTitle: string,
  requested: number[] | null,
): Promise<GrabOutcome> => {
  if (requested === null || requested.length === 0) {
    return deps.outcome(existing, release, seriesTitle, false);
  }

  const known = new Set(existing.episodes);
  const added = sortedUnique(requested.filter((episode) => !known.has(episode)));
  if (added.length === 0) {
    return deps.outcome(existing, release, seriesTitle, false);
  }

  // A TokyoTosho release has no infohash, so no file can be selected by hash. The row keeps its
  // list and records the honest reason instead of publishing an event the client cannot apply.
  if (release.infoHash === null) {
    const recorded = await deps.queue.setEpisodes(existing.id, [...existing.episodes], {
      lastError: 'info_hash_missing',
    });
    return deps.outcome(recorded ?? existing, release, seriesTitle, false);
  }

  const union = sortedUnique([...existing.episodes, ...added]);
  // A retried union clears an earlier transient failure; the publish below writes a fresh one.
  const updated = await deps.queue.setEpisodes(existing.id, union, { lastError: null });
  if (updated === null) throw new Error(`queue item ${existing.id} disappeared during the grab`);

  const published = await deps.publish(
    'download.files-selected',
    {
      download_id: updated.id,
      info_hash: normaliseInfoHash(release.infoHash),
      season: existing.season,
      episodes: added,
    } satisfies DownloadEpisodesSelectedPayload,
    `${updated.id}:files:e${added.join('-')}`,
  );

  if (published.eventId === null) {
    const failed = await deps.queue.setEpisodes(existing.id, union, {
      lastError: HUB_UNAVAILABLE,
    });
    return deps.outcome(failed ?? updated, release, seriesTitle, false);
  }

  return deps.outcome(updated, release, seriesTitle, false);
};
