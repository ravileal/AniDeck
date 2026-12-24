/**
 * The "second grab of a live pack" flow (T19.3, S71).
 *
 * Row rule: a disjoint, superset or partially-overlapping request SUMS onto the row
 * (clicking episode by episode still builds the pack); a proper-subset request
 * REPLACES the row with the request (a season pack narrowed by an explicit episode
 * pick); an equal request is a no-op — no write, no publish.
 *
 * What is published is never the row alone and never only the addition: the
 * `episodes` of `download.files-selected` is the FULL active set of the torrent
 * hash (S71, `active-episodes.ts`), which the executor applies as replace. That is
 * what keeps a sibling row's episodes wanted and an imported row's episodes out,
 * and lets the set shrink when an episode is deleted from the library.
 */
import { normaliseInfoHash } from '@ravileal/anideck-domain';
import type { AppTopic, PublishResult } from '@ravileal/anideck-event-hub';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem, Release } from '../db/types.js';
import type { DownloadEpisodesSelectedPayload } from './dto/grab.events.js';
import type { GrabOutcome } from './grab.helpers.js';
import { HUB_UNAVAILABLE, sortedUnique } from './grab.helpers.js';
import { activeEpisodesForHash } from './active-episodes.js';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';

/**
 * Spec 59: the pending `download.queued` outbox must reflect the extend's current episodes/
 * active set before its next delivery attempt. A row with no pending outbox is a no-op.
 */
export interface ExtendDeps {
  readonly queue: QueueRepository;
  readonly publish: <T>(
    topic: AppTopic,
    payload: T,
    idempotencyKey: string,
  ) => Promise<PublishResult>;
  readonly refreshOutbox?: (item: QueueItem, activeEpisodes: readonly number[]) => Promise<void>;
  readonly outcome: (
    item: QueueItem,
    release: Release,
    seriesTitle: string,
    created: boolean,
  ) => Promise<GrabOutcome>;
}

/**
 * Publish the active set for the row; a hub outage is recorded on the row
 * (`hub_unavailable`) and the row still answers — it is already durable.
 */
const publishActiveSet = async (
  deps: ExtendDeps,
  existing: QueueItem,
  desired: readonly number[],
  active: readonly number[],
  infoHash: string,
  current: QueueItem,
  release: Release,
): Promise<QueueItem> => {
  const published = await deps.publish(
    'download.files-selected',
    {
      download_id: current.id,
      info_hash: normaliseInfoHash(infoHash),
      season: existing.season,
      ...(isUnlabeledBatch(release.parsed) ? { season_agnostic: true } : {}),
      episodes: [...active],
    } satisfies DownloadEpisodesSelectedPayload,
    `${current.id}:files:e${active.join('-')}`,
  );
  if (published.eventId !== null) return current;
  const failed = await deps.queue.setEpisodes(existing.id, [...desired], {
    lastError: HUB_UNAVAILABLE,
  });
  return failed ?? current;
};

/**
 * A second grab of the same live pack extends the row instead of answering a stale
 * row (T19.3), under the S71 row rule. Only an explicit `episodes` can extend: a
 * season grab is still answered as-is.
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

  const known = sortedUnique(existing.episodes);
  const wanted = sortedUnique(requested);
  const knownSet = new Set(known);
  const isSubset = wanted.every((episode) => knownSet.has(episode));
  if (isSubset && wanted.length === known.length) {
    return deps.outcome(existing, release, seriesTitle, false);
  }
  const desired = isSubset ? wanted : sortedUnique([...known, ...wanted]);

  // A TokyoTosho release has no infohash, so no file can be selected by hash. The row keeps its
  // list and records the honest reason instead of publishing an event the client cannot apply.
  if (release.infoHash === null) {
    const recorded = await deps.queue.setEpisodes(existing.id, [...existing.episodes], {
      lastError: 'info_hash_missing',
    });
    return deps.outcome(recorded ?? existing, release, seriesTitle, false);
  }

  // A retried row clears an earlier transient failure; the publish below writes a fresh one.
  const updated = await deps.queue.setEpisodes(existing.id, desired, { lastError: null });
  if (updated === null) throw new Error(`queue item ${existing.id} disappeared during the grab`);

  const active = await activeEpisodesForHash(deps.queue, release.infoHash, existing.season);
  const effectiveActive = active.length === 0 ? desired : active;
  await deps.refreshOutbox?.(updated, effectiveActive);
  const answered = await publishActiveSet(
    deps,
    existing,
    desired,
    effectiveActive,
    release.infoHash,
    updated,
    release,
  );
  return deps.outcome(answered, release, seriesTitle, false);
};
