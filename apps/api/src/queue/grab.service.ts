/**
 * Business logic of `POST /api/v1/queue` (task T4.2).
 *
 * The sequence is the plan §8 one and the order matters:
 *
 * 1. the release row is loaded; a missing id is 404 `release_not_found` (nothing written);
 * 2. an active queue item for the same `release_id` (`queued|published|downloading`) is returned
 *    as-is: the endpoint is idempotent per release while the download is in flight, and the
 *    second POST publishes nothing, so the hub never sees a duplicate delivery. A **settled** row
 *    of the same release does not block anything, and an episode another row is genuinely
 *    downloading answers 409 `already_active` (T53);
 * 3. the row is inserted as `queued` with a fresh uuid — that uuid is the `download_id` of both
 *    hub events; `download.queued` uses it as its idempotency key, `episode.grabbed` appends
 *    `:grabbed` because the hub deduplicates keys across topics;
 * 4. `download.queued` is published, then the row moves to `published`, recording the hub event
 *    id in `queue_item_transitions`;
 * 5. `episode.grabbed` is published and its event id is recorded with a second transition row
 *    (`published → published`, the state machine has no "grabbed" state — only the audit row is
 *    appended);
 * 6. the response is 202 with the `QueueItemDTO` (200 on the idempotent replay).
 *
 * Hub outage: `EventPublisher` reports it as `{eventId: null, status: 0}` (and this service also
 * treats a thrown error the same way). The row stays `queued` with `lastError = hub_unavailable`
 * and the request still answers 202 — the T4.3 retry endpoint republishes `download.queued`
 * instead of the user having to create a second queue row.
 *
 * Magnet/torrent URL: the release row stores the feed `guid` and the infohash. A grab copies the
 * infohash and derives a magnet from it (`magnet:?xt=urn:btih:<hash>`); `torrent_url` is only set
 * when there is no infohash (TokyoTosho), because then `guid` is the only handle the downloader
 * has. The T5.1 executor accepts either field and fails when both are absent.
 */
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type {
  AppTopic,
  EventPublisherPort,
  PublishResult,
} from '@ravileal/anime-tracker-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import {
  DATABASE_CONTEXT,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { QueueItem, QueueState, Release } from '../db/types.js';
import type { CreateGrabDto } from './dto/grab.dto.js';
import { toQueueItemDto, toQueueTransitionDto } from './dto/queue-item.dto.js';
import { extendActiveGrab } from './grab.extend.js';
import {
  HUB_UNAVAILABLE,
  buildCreateInput,
  grabbedIdempotencyKey,
  parseGrabInput,
  parsedEpisodes,
  parsedSeason,
  sortedUnique,
} from './grab.helpers.js';
import type { GrabChainOptions, GrabOutcome } from './grab.helpers.js';
import { buildGrabQueuedPayload, buildGrabbedPayload } from './grab.payload.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

export {
  HUB_UNAVAILABLE,
  grabbedIdempotencyKey,
  inPlaceDirectory,
  narrowsToEpisodes,
} from './grab.helpers.js';
export type { GrabChainOptions, GrabOutcome } from './grab.helpers.js';

@Injectable()
export class GrabService {
  private readonly logger = new Logger(GrabService.name);

  constructor(
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(SERIES_REPOSITORY) private readonly series: SeriesRepository,
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(TorrentWatchdogClock) private readonly clock: TorrentWatchdogClock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async grab(input: CreateGrabDto, chain?: GrabChainOptions): Promise<GrabOutcome> {
    const { releaseId, seasonOverride, episodesOverride } = parseGrabInput(input);

    const release = await this.releases.findById(releaseId);
    if (release === null) throw new NotFoundException({ error: 'release_not_found' });

    await this.rejectBlocked(release);

    const series = await this.series.findById(release.seriesId);
    if (series === null) throw new NotFoundException({ error: 'series_not_found' });

    const existing = await this.queue.findActiveByRelease(releaseId);
    if (existing !== null) {
      return this.extend(existing, release, series.titleRomaji, episodesOverride ?? null);
    }

    // An unnumbered pack names no season (T9.8), so the series' own season is the only honest
    // answer; `1` remains the last resort for a row that predates the column.
    const season = seasonOverride ?? parsedSeason(release.parsed) ?? series.seasonIndex;
    const episodes = episodesOverride ?? parsedEpisodes(release.parsed);

    // T53: only a row that is still working on the episode can refuse the request. A settled row
    // (`imported`/`importing`/`failed`/`cancelled`/`swapped`) never blocks it: the file it produced
    // is gone, or the user gave up on that attempt — and "baixar de novo" is exactly the request a
    // terminal row used to make impossible.
    await this.rejectEpisodeAlreadyActive(release.seriesId, season, episodesOverride);

    const item = await this.queue.create(buildCreateInput(release, season, episodes, chain));
    this.logger.log(`queued download ${item.id} for release ${release.id}`);
    // The watchdog's clock lives in the hub and is paused while nothing is in flight: this row is
    // the reason to wake it. Not awaited — a slow hub must not delay the grab (T28.5).
    void this.clock.wake();

    const finalItem = await this.publishPipeline(item, release, series.titleRomaji, series.id);
    return this.outcome(finalItem, release, series.titleRomaji, true);
  }

  /** `download.queued`, the `published` record, `episode.grabbed` and its audit row, in order. */
  private async publishPipeline(
    item: QueueItem,
    release: Release,
    seriesTitle: string,
    seriesId: number,
  ): Promise<QueueItem> {
    const queued = await this.publish(
      'download.queued',
      buildGrabQueuedPayload(this.config, item, release, seriesTitle),
      item.id,
    );
    if (queued.eventId === null) {
      // Nothing was delivered, so the pipeline stays at its first state until a retry republishes.
      return this.record(item.id, 'queued', null, HUB_UNAVAILABLE);
    }
    const published = await this.record(item.id, 'published', queued.eventId);

    const grabbed = await this.publish(
      'episode.grabbed',
      buildGrabbedPayload(published, seriesTitle, seriesId),
      grabbedIdempotencyKey(published.id),
    );
    return this.record(
      published.id,
      'published',
      grabbed.eventId,
      grabbed.eventId === null ? HUB_UNAVAILABLE : null,
    );
  }

  /** A second grab of the same live pack adds an episode instead of answering a stale row. */
  private extend(
    existing: QueueItem,
    release: Release,
    seriesTitle: string,
    requested: number[] | null,
  ): Promise<GrabOutcome> {
    return extendActiveGrab(
      {
        queue: this.queue,
        publish: (topic, payload, key) => this.publish(topic, payload, key),
        outcome: (item, row, title, created) => this.outcome(item, row, title, created),
      },
      existing,
      release,
      seriesTitle,
      requested,
    );
  }

  /**
   * A refused infohash never reaches the download client again: T6.2 records non-transient import
   * failures in `blocklist`, and `POST /api/v1/queue` answers 409 `release_blocked` with the
   * stored reason instead of creating a queue row that can only fail the same way.
   */
  private async rejectBlocked(release: Release): Promise<void> {
    if (release.infoHash === null) return;

    const blocked = await this.database
      .knex('blocklist')
      .where('info_hash', normaliseInfoHash(release.infoHash))
      .first();

    if (blocked === undefined) return;
    const reason = typeof blocked.reason === 'string' ? blocked.reason : 'import_failed';
    throw new ConflictException({
      error: 'release_blocked',
      message: `release_blocked: ${reason}`,
    });
  }

  /**
   * 409 `already_active` — the one conflict an explicit download can still hit (T53).
   *
   * The check is per **episode**, not per release: the same episode being downloaded by another
   * release would fetch the same bytes twice, and the row already in flight is the answer the
   * caller should watch instead. Only a request that names its episodes is checked; a season/pack
   * grab keeps the bulk download's own per-episode skip rule, which already knows which episodes
   * are covered. The `state` and `downloadId` ride in the body so the screen can name the download
   * it found instead of a generic "já está na fila".
   */
  private async rejectEpisodeAlreadyActive(
    seriesId: number,
    season: number,
    requested: readonly number[] | undefined,
  ): Promise<void> {
    if (requested === undefined) return;
    for (const episode of sortedUnique(requested)) {
      const occupied = await this.queue.findActiveByEpisode(seriesId, season, episode);
      if (occupied === null) continue;
      throw new ConflictException({
        error: 'already_active',
        downloadId: occupied.id,
        state: occupied.state,
        episode,
        message: `episode ${episode} is already ${occupied.state}`,
      });
    }
  }

  /**
   * Appends a transition row and returns the updated item. A `null` here means the row vanished
   * between two writes (a concurrent delete), which is a bug rather than a user-facing 404.
   */
  private async record(
    id: string,
    to: QueueState,
    eventId: number | null,
    lastError: string | null = null,
  ): Promise<QueueItem> {
    const updated = await this.queue.transition(id, to, { eventId, lastError });
    if (updated === null) throw new Error(`queue item ${id} disappeared during the grab`);
    return updated;
  }

  /** 202/200 share this shape: the DTO plus the transition rows that carry the hub event ids. */
  private async outcome(
    item: QueueItem,
    release: Release,
    seriesTitle: string,
    created: boolean,
  ): Promise<GrabOutcome> {
    const transitions = await this.queue.listTransitions(item.id);
    return {
      item: {
        ...toQueueItemDto(item, { seriesTitle, release, transitions }),
        transitions: transitions.map(toQueueTransitionDto),
      },
      created,
    };
  }

  /**
   * Best-effort publish: the queue row is already durable, so an outage (or a `strict` publisher
   * throwing) is reported as `eventId: null` and turned into `lastError` by the caller instead of
   * a 5xx that would make the user create a duplicate grab.
   */
  private async publish<T>(
    topic: AppTopic,
    payload: T,
    idempotencyKey: string,
  ): Promise<PublishResult> {
    try {
      return await this.publisher.publish(topic, payload, { idempotencyKey });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`could not publish ${topic} (${idempotencyKey}): ${message}`);
      return { eventId: null, status: 0 };
    }
  }
}
