import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type {
  AppTopic,
  EventPublisherPort,
  PublishResult,
} from '@ravileal/anime-tracker-event-hub';
import path from 'node:path';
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
import type { ParsedReleaseData, QueueItem, QueueState, Release } from '../db/types.js';
import { sanitizeSegment } from '../importer/naming.js';
import type { CreateGrabDto } from './dto/grab.dto.js';
import type {
  DownloadEpisodesSelectedPayload,
  DownloadQueuedPayload,
  EpisodeGrabbedPayload,
} from './dto/grab.events.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { toQueueItemDto, toQueueTransitionDto } from './dto/queue-item.dto.js';

/**
 * `last_error` written when a hub publish does not produce an event id. Shared with T4.3: the
 * retry endpoint reads it and republishes `download.queued` for the same row.
 */
export const HUB_UNAVAILABLE = 'hub_unavailable';

/**
 * Idempotency key of `episode.grabbed`. The hub deduplicates keys **globally**, not per topic (the
 * real sandbox answers 200 with the `download.queued` event id when both use `download_id`), so the
 * grab event needs its own derived key to exist at all while staying independently idempotent.
 */
export const grabbedIdempotencyKey = (downloadId: string): string => `${downloadId}:grabbed`;

/**
 * In-place destination of a torrent (`ANIME_INPLACE=1`): the series folder inside `LIBRARY_PATH`,
 * built with the same sanitiser the target-path builder uses, so the downloader writes exactly
 * where the importer will look. `undefined` keeps the client's configured download dir.
 */
export const inPlaceDirectory = (config: AppConfig, seriesTitle: string): string | undefined => {
  if (!config.inPlace) return undefined;
  const series = sanitizeSegment(seriesTitle) || 'Unknown Series';
  return path.join(config.libraryPath, series);
};

/**
 * `true` when the row asks for fewer episodes than the release names (T19.3): the row's list is the
 * caller's intent, `parsed.episodes` is the title's coverage, and a season grab leaves the two equal.
 */
export const narrowsToEpisodes = (
  episodes: readonly number[],
  parsed: ParsedReleaseData,
): boolean => {
  if (episodes.length === 0) return false;
  const named = parsedEpisodes(parsed);
  return episodes.length !== named.length || episodes.some((n) => !named.includes(n));
};

export interface GrabOutcome {
  item: QueueItemDto;
  /** `true` for a fresh grab (202), `false` when an active row already existed (200). */
  created: boolean;
}

/**
 * Watchdog chain fields of a replacement row (T28.3). Deliberately a second argument instead of
 * widening `CreateGrabDto`: the HTTP body never sets a chain, only `TorrentSwapService` does.
 */
export interface GrabChainOptions {
  /** Root download id of the chain. */
  chainId: string;
  /** Position of the new row in the chain (previous row's `swapIndex` + 1). */
  swapIndex: number;
  /** Verdict that caused the replacement (`no_peers` | `idle` | `missing`). */
  swapReason: string;
}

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
    const releaseId = requirePositiveInteger('releaseId', input?.releaseId);
    const seasonOverride = optionalPositiveInteger('season', input?.season);
    const episodesOverride = optionalEpisodes(input?.episodes);

    const release = await this.releases.findById(releaseId);
    if (release === null) throw new NotFoundException({ error: 'release_not_found' });

    await this.rejectBlocked(release);

    const series = await this.series.findById(release.seriesId);
    if (series === null) throw new NotFoundException({ error: 'series_not_found' });

    const existing = await this.queue.findActiveByRelease(releaseId);
    if (existing !== null) {
      return this.extendActive(existing, release, series.titleRomaji, episodesOverride ?? null);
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
    const magnet = release.infoHash === null ? null : `magnet:?xt=urn:btih:${release.infoHash}`;
    // Without an infohash the feed's guid is the only download handle the executor can use.
    const torrentUrl = release.infoHash === null ? release.guid : null;

    let item = await this.queue.create({
      seriesId: release.seriesId,
      releaseId: release.id,
      season,
      episodes,
      magnet,
      torrentUrl,
      infoHash: release.infoHash,
      chainId: chain?.chainId ?? null,
      swapIndex: chain?.swapIndex ?? 0,
      swapReason: chain?.swapReason ?? null,
    });
    this.logger.log(`queued download ${item.id} for release ${release.id}`);
    // The watchdog's clock lives in the hub and is paused while nothing is in flight: this row is
    // the reason to wake it. Not awaited — a slow hub must not delay the grab (T28.5).
    void this.clock.wake();

    const queued = await this.publish(
      'download.queued',
      this.queuedPayload(item, release, series.titleRomaji),
      item.id,
    );
    if (queued.eventId === null) {
      // Nothing was delivered, so the pipeline stays at its first state until a retry republishes.
      item = await this.record(item.id, 'queued', null, HUB_UNAVAILABLE);
      return this.outcome(item, release, series.titleRomaji, true);
    }
    item = await this.record(item.id, 'published', queued.eventId);

    const grabbed = await this.publish(
      'episode.grabbed',
      this.grabbedPayload(item, series.titleRomaji, series.id),
      grabbedIdempotencyKey(item.id),
    );
    item = await this.record(
      item.id,
      'published',
      grabbed.eventId,
      grabbed.eventId === null ? HUB_UNAVAILABLE : null,
    );

    return this.outcome(item, release, series.titleRomaji, true);
  }

  /**
   * A second grab of the same live pack **adds** an episode instead of returning a row that never
   * learns about it (T19.3). Only an explicit `episodes` can extend: a season grab is still answered
   * as-is, and a request that names nothing new writes nothing and publishes nothing.
   */
  private async extendActive(
    existing: QueueItem,
    release: Release,
    seriesTitle: string,
    requested: number[] | null,
  ): Promise<GrabOutcome> {
    if (requested === null || requested.length === 0) {
      return this.outcome(existing, release, seriesTitle, false);
    }

    const known = new Set(existing.episodes);
    const added = sortedUnique(requested.filter((episode) => !known.has(episode)));
    if (added.length === 0) {
      return this.outcome(existing, release, seriesTitle, false);
    }

    // A TokyoTosho release has no infohash, so no file can be selected by hash. The row keeps its
    // list and records the honest reason instead of publishing an event the client cannot apply.
    if (release.infoHash === null) {
      const recorded = await this.queue.setEpisodes(existing.id, [...existing.episodes], {
        lastError: 'info_hash_missing',
      });
      return this.outcome(recorded ?? existing, release, seriesTitle, false);
    }

    const union = sortedUnique([...existing.episodes, ...added]);
    // A retried union clears an earlier transient failure; the publish below writes a fresh one.
    const updated = await this.queue.setEpisodes(existing.id, union, { lastError: null });
    if (updated === null) throw new Error(`queue item ${existing.id} disappeared during the grab`);

    const published = await this.publish(
      'download.files-selected',
      {
        download_id: updated.id,
        info_hash: normaliseInfoHash(release.infoHash),
        episodes: added,
      } satisfies DownloadEpisodesSelectedPayload,
      `${updated.id}:files:e${added.join('-')}`,
    );

    if (published.eventId === null) {
      const failed = await this.queue.setEpisodes(existing.id, union, {
        lastError: HUB_UNAVAILABLE,
      });
      return this.outcome(failed ?? updated, release, seriesTitle, false);
    }

    return this.outcome(updated, release, seriesTitle, false);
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

  private queuedPayload(
    item: QueueItem,
    release: Release,
    seriesTitle: string,
  ): DownloadQueuedPayload {
    const dir = inPlaceDirectory(this.config, seriesTitle);
    return {
      download_id: item.id,
      title: release.title,
      magnet: item.magnet,
      torrent_url: item.torrentUrl,
      info_hash: item.infoHash,
      series_id: release.seriesId,
      series_title: seriesTitle,
      // Only in-place grabs name a destination; otherwise the download dir is the client's own.
      ...(dir === undefined ? {} : { dir }),
      season: item.season,
      episodes: [...item.episodes],
      narrow_to_episodes: narrowsToEpisodes(item.episodes, release.parsed),
      indexer: release.indexer,
      size: release.size,
      quality: qualityOf(release.parsed),
    };
  }

  private grabbedPayload(
    item: QueueItem,
    seriesTitle: string,
    seriesId: number,
  ): EpisodeGrabbedPayload {
    return {
      event: 'Grab',
      title: seriesTitle,
      series_id: seriesId,
      season: item.season,
      episodes: [...item.episodes],
      download_id: item.id,
      path: null,
    };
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
      this.logger.error(`could not publish ${topic} (${idempotencyKey}): ${describe(error)}`);
      return { eventId: null, status: 0 };
    }
  }
}

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

const requirePositiveInteger = (name: string, value: unknown): number => {
  if (!isPositiveInteger(value))
    throw new BadRequestException(`${name} must be a positive integer`);
  return value;
};

const optionalPositiveInteger = (name: string, value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  return requirePositiveInteger(name, value);
};

const optionalEpisodes = (value: unknown): number[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || !value.every(isPositiveInteger)) {
    throw new BadRequestException('episodes must be a non-empty array of positive integers');
  }
  return [...value];
};

const parsedSeason = (parsed: ParsedReleaseData): number | null => {
  const season = parsed.season;
  return isPositiveInteger(season) ? season : null;
};

const parsedEpisodes = (parsed: ParsedReleaseData): number[] => {
  const episodes = parsed.episodes;
  return Array.isArray(episodes) ? episodes.filter(isPositiveInteger) : [];
};

/** Ascending, de-duplicated episode list (`setEpisodes` persists the same shape). */
const sortedUnique = (episodes: readonly number[]): number[] =>
  [...new Set(episodes.filter(isPositiveInteger))].sort((left, right) => left - right);

const qualityOf = (parsed: ParsedReleaseData): string | null => {
  const resolution = parsed.resolution;
  return typeof resolution === 'string' && resolution !== '' ? resolution : null;
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
