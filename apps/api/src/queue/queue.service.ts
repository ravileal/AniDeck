import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  CANCELLED_BY_USER,
  IMPORT_ELIGIBLE_STATES,
  normaliseInfoHash,
} from '@ravileal/anime-tracker-domain';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort, PublishResult } from '@ravileal/anime-tracker-event-hub';
import { QUEUE_REPOSITORY, RELEASE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { ParsedReleaseData, QueueItem, QueueState, Release } from '../db/types.js';
import {
  QUEUE_STATES,
  isActiveQueueState,
  isQueueState,
  isTerminalQueueState,
} from '../db/types.js';
import type { DownloadQueuedPayload } from './dto/grab.events.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { toQueueItemDto, toQueueTransitionDto } from './dto/queue-item.dto.js';
import {
  toQueueHistoryItem,
  toQueueHistorySwap,
  toQueueSwapFeed,
} from './dto/queue-history.dto.js';
import type { QueueHistoryDto, QueueSwapFeedDto } from './dto/queue-history.dto.js';
import { HUB_UNAVAILABLE, inPlaceDirectory, narrowsToEpisodes } from './grab.service.js';
import { findEpisodeDownload } from '../series/series.episodes.js';
import { IMPORT_PORT } from './importer.port.js';
import type { DownloadCompletedPayload, ImporterPort } from './importer.port.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { PLAYER_PORT } from '../player/player.port.js';
import type { PlayerPort } from '../player/player.port.js';
import { TransmissionUnavailableError } from './transmission.client.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

/** `last_error` written when the importer returns/produces a failure without a usable message. */
export const IMPORT_FAILED = 'import_failed';

/** The hub activity the queue's refresh button runs on demand (T25.1). */
export const PROGRESS_TICK_SLUG = 'download-progress-tick';

/** Budget for the "run the sampler now" call; the sampler itself answers at once. */
export const PROGRESS_TICK_TIMEOUT_MS = 5_000;

/** 409 reason of a pause on a download the player's own client is carrying (T43). */
export const PLAYER_SIDE_DOWNLOAD = 'player_side_download';

/**
 * Payload of `POST /api/v1/events/subtitle.status` — what the translator publishes to the hub
 * (T26.1). `file` and `path` are the same fact under two names (the translator grew the second
 * one), and `seconds` is informational: the queue screen does not show how long a translation took.
 */
export interface SubtitleStatusPayload {
  status: string;
  file?: string;
  path?: string;
  reason?: string | null;
  seconds?: number | null;
}

/**
 * Answer of that subscriber. `recorded:false` covers both "the tracker never imported this file"
 * and "a malformed delivery" — the hub retries any non-2xx forever, and neither is an error the
 * retry could fix.
 */
export interface SubtitleStatusOutcome extends Record<string, unknown> {
  ok: true;
  recorded: boolean;
}

/**
 * Answer of `POST /api/v1/events/download.completed` (docs/contracts.md). `reason` is only present
 * when the delivery did not import anything, so a plain success stays `{ok:true,imported:true}`.
 */
export interface CompletionOutcome extends Record<string, unknown> {
  ok: true;
  imported: boolean;
  reason?: 'unknown_download' | 'already_imported' | 'not_eligible' | 'import_failed';
}

/**
 * Queue read/transition logic (task T4.3): list, detail, retry, cancel and the
 * `download.completed` subscriber work.
 *
 * State machine rules come from `packages/domain` (T1.2) and the persisted writes from
 * `QueueRepository` (T1.1); this service only decides *which* edge is legal for a request and what
 * the hub sees.
 *
 * Retry ordering is deliberate: the row moves `failed → queued` **before** `download.queued` is
 * republished. The subscriber answers `200 not_eligible` for a `failed` item, so publishing first
 * would let the hub mark a delivery as done that can never import. The event id is appended as a
 * second, DB-only `queued → queued` transition row (the same audit trick the grab uses), because
 * the repository cannot amend the row it just wrote.
 */
@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name);

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(SERIES_REPOSITORY) private readonly series: SeriesRepository,
    @Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort,
    @Inject(IMPORT_PORT) private readonly importer: ImporterPort,
    @Inject(TRANSMISSION_PORT) private readonly transmission: TransmissionPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(TorrentWatchdogClock) private readonly clock: TorrentWatchdogClock,
    /**
     * The player's client is a second download client (T36). It is optional because the queue must
     * work on a stack without a player: absent means "nothing can be player-side", never a crash.
     */
    @Optional()
    @Inject(PLAYER_PORT)
    private readonly player: PlayerPort | null = null,
  ) {}

  /**
   * `GET /api/v1/queue?state=` — newest first, matching the repository's `created_at DESC, id DESC`
   * order.
   *
   * Four queries regardless of row count: the joined rows, then every transition, every imported
   * file and every translation for those ids, each in one `whereIn` (T26.1). The last two are what
   * keeps the 3 s poll flat — a file lookup per row would be N round trips per poll. The empty list
   * skips the second, third and fourth queries entirely (each repository method answers an empty map
   * without touching the database).
   */
  async list(state?: string): Promise<QueueItemDto[]> {
    const filter = state === undefined || state === '' ? {} : { state: requireQueueState(state) };
    const items = await this.queue.listWithContext(filter);
    const ids = items.map((item) => item.id);
    const [transitions, files, translations, swaps] = await Promise.all([
      this.queue.listTransitionsFor(ids),
      this.queue.listImportedFiles(items),
      this.queue.findTranslations(ids),
      this.queue.findSwapSummaries(items),
    ]);
    return items.map((item) =>
      toQueueItemDto(item, {
        seriesTitle: item.seriesTitle,
        release: item.release,
        transitions: transitions.get(item.id) ?? [],
        files: files.get(item.id) ?? [],
        translation: translations.get(item.id) ?? null,
        swap: swaps.get(item.id) ?? null,
      }),
    );
  }

  /** `GET /api/v1/queue/:id` — includes the transition history with the hub event ids. */
  async detail(id: string): Promise<QueueItemDto> {
    const item = await this.queue.findByIdWithTransitions(id);
    if (item === null) throw new NotFoundException({ error: 'not_found' });

    const series = await this.series.findById(item.seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    const [release, files, translations, swaps] = await Promise.all([
      item.releaseId === null ? null : this.releases.findById(item.releaseId),
      this.queue.listImportedFiles([item]),
      this.queue.findTranslations([item.id]),
      this.queue.findSwapSummaries([item]),
    ]);

    return {
      ...toQueueItemDto(item, {
        seriesTitle: series.titleRomaji,
        release,
        transitions: item.transitions,
        files: files.get(item.id) ?? [],
        translation: translations.get(item.id) ?? null,
        swap: swaps.get(item.id) ?? null,
      }),
      transitions: item.transitions.map(toQueueTransitionDto),
    };
  }

  /**
   * `GET /api/v1/queue/:id/history` (T28.3): the whole watchdog chain of one download.
   *
   * Any row of the chain answers the same document; the chain id is the root's download id. The
   * rows are ascending by `swapIndex`, the swaps ascending by `at`, and `health` is the snapshot of
   * the last probe (`null` for a row that was never probed).
   */
  async history(id: string): Promise<QueueHistoryDto> {
    const item = await this.queue.findById(id);
    if (item === null) throw new NotFoundException({ error: 'queue_item_not_found' });

    const chainId = item.chainId ?? item.id;
    const [items, swaps] = await Promise.all([
      this.queue.listByChainWithContext(chainId),
      this.queue.listSwapsByChain(chainId),
    ]);
    return {
      chainId,
      items: items.map(toQueueHistoryItem),
      swaps: swaps.map(toQueueHistorySwap),
    };
  }

  /**
   * `GET /api/v1/queue/swaps?sinceHours=&limit=` (T28.3): the notification feed, newest first.
   * `sinceHours` is clamped to 1..168 (one week) and `limit` to 1..200; a non-numeric value falls
   * back to the default instead of a 400, because a feed URL is not a query language.
   */
  async swaps(sinceHoursRaw?: string, limitRaw?: string): Promise<QueueSwapFeedDto> {
    const sinceHours = clampQuery(sinceHoursRaw, 24, 1, 168);
    const limit = clampQuery(limitRaw, 50, 1, 200);
    const since = new Date(Date.now() - sinceHours * 3_600_000).toISOString();
    const swaps = await this.queue.listSwapsSince(since, limit);
    return toQueueSwapFeed(sinceHours, swaps);
  }

  /**
   * `POST /api/v1/queue/:id/retry` — only from `failed`, 409 otherwise. `attempts` grows by one,
   * `lastError` is cleared, and `download.queued` is republished with the SAME idempotency key
   * (`download_id`): the hub deduplicates globally, so the retry never creates a second event row.
   */
  async retry(id: string): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (item.state !== 'failed') throw new ConflictException({ error: 'not_failed' });

    const release = item.releaseId === null ? null : await this.releases.findById(item.releaseId);
    const series = await this.series.findById(item.seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const queued = await this.queue.transition(id, 'queued', {
      bumpAttempts: true,
      lastError: null,
    });
    if (queued === null) throw new NotFoundException({ error: 'not_found' });

    const published = await this.publishQueued(queued, release, series.titleRomaji);
    await this.queue.transition(id, 'queued', {
      eventId: published.eventId,
      lastError: published.eventId === null ? HUB_UNAVAILABLE : null,
    });
    // A retried row is a download in flight again, and the watchdog's clock may be paused (T28.5).
    if (published.eventId !== null) void this.clock.wake();

    return this.detail(id);
  }

  /**
   * `POST /api/v1/queue/:id/cancel` — `queued|published|downloading → cancelled` with
   * `lastError='cancelled_by_user'`; terminal states (`imported`, `failed`, `cancelled`) and
   * `importing` answer 409 (T31.1).
   *
   * The transition is written **before** the download client is called, so a dead or slow
   * Transmission can never leave an active row behind. Once the row is durable in `cancelled` the
   * torrent and the bytes it already wrote are removed from the client and `downloadRemovedAt` is
   * stamped.
   *
   * A removal failure is logged once and swallowed: the request did what it promised (the row is
   * cancelled), and returning 502 after the state changed would report a failure that did not
   * happen. The payload can still be cleaned later through `DELETE /api/v1/queue/:id/file`, which
   * accepts a `cancelled` row precisely because it is terminal.
   *
   * The library is not touched: `episode_files` is written only by the importer, which runs after
   * the row left the active states, so cancelling an active row can never own a library file.
   */
  async cancel(id: string): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (!isActiveQueueState(item.state)) {
      throw new ConflictException({ error: 'not_cancellable' });
    }

    const cancelled = await this.queue.transition(id, 'cancelled', {
      lastError: CANCELLED_BY_USER,
    });
    if (cancelled === null) throw new NotFoundException({ error: 'not_found' });
    /*
     * A paused row that is cancelled has no stopped torrent to resume (T43): clearing the marker
     * keeps the row honest. The DTO already hides it on terminal states; this keeps the column from
     * carrying a fact that no longer exists.
     */
    if (cancelled.pausedAt != null) await this.queue.markPaused(id, null);

    const infoHash = cancelled.infoHash?.trim() ?? '';
    if (infoHash !== '') {
      try {
        await this.transmission.removeTorrent(infoHash, true);
        await this.queue.markDownloadRemoved(id, new Date().toISOString());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`could not remove the torrent of download ${id}: ${message}`);
      }
    }

    return this.detail(id);
  }

  /**
   * `POST /api/v1/queue/:id/pause` (T43): stops the torrent in the download client and records
   * `pausedAt`. It is **not** a cancel: nothing is removed, the state does not change and the
   * release stays occupied, so the same row is the one `resume` continues.
   *
   * Only an in-flight row (`queued|published|downloading`) that is not already paused is pausable;
   * everything else answers 409 `not_pausable`, and a row without an infohash answers 409
   * `info_hash_missing` because there is nothing to name to the client.
   *
   * The client is called **before** the marker is written: if Transmission cannot answer, the
   * request fails with 502 and the row keeps `pausedAt:null`, because a marker the client never
   * honoured would make the screen lie and would freeze the watchdog on a download that is still
   * running. A torrent the client does not have yet is not a failure: a `queued` row is allowed to
   * be paused before the executor adds it.
   *
   * A download carried by the player's own client is refused with 409 `player_side_download`:
   * `torrent-stop` would only stop the tracker's copy, and the screen must hide the button instead
   * of pretending the video paused.
   */
  async pause(id: string): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (!isActiveQueueState(item.state) || item.pausedAt != null) {
      throw new ConflictException({ error: 'not_pausable' });
    }

    const infoHash = this.requireInfoHash(item);
    await this.refusePlayerSide(infoHash);

    try {
      await this.transmission.stopTorrent(infoHash);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    const paused = await this.queue.markPaused(id, new Date().toISOString());
    if (paused === null) throw new NotFoundException({ error: 'not_found' });
    return this.detail(id);
  }

  /**
   * `POST /api/v1/queue/:id/resume` (T43): `torrent-start` and the marker cleared.
   *
   * Only a row that is paused (and still in flight) is resumable; anything else answers 409
   * `not_paused`. The client is called first for the same reason as `pause`: a client that cannot
   * answer leaves the row honestly paused instead of reporting a start that did not happen.
   *
   * The watchdog clock is woken because a paused row is not probed and therefore does not keep the
   * hub activity awake (T28.5): without this line a resumed torrent would be unwatched until some
   * other write happened to resume the clock.
   */
  async resume(id: string): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (item.pausedAt == null || !isActiveQueueState(item.state)) {
      throw new ConflictException({ error: 'not_paused' });
    }

    const infoHash = this.requireInfoHash(item);
    try {
      await this.transmission.startTorrent(infoHash);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    const resumed = await this.queue.markPaused(id, null);
    if (resumed === null) throw new NotFoundException({ error: 'not_found' });
    void this.clock.wake();
    return this.detail(id);
  }

  /**
   * `POST /api/v1/queue/refresh` (T25.1): runs the hub's `download-progress-tick` activity now.
   *
   * The sampler is a hub activity, not a timer inside the api, so the button does not read the
   * download client — it asks the only component that owns the clock to take a sample this second.
   * The sample then travels the normal path (command → `download.progress` → the api's SSE relay),
   * which is why the screen updates without a second route. A hub that refuses or does not answer
   * in time is a `502 hub_unavailable`: the button must say it failed instead of pretending the
   * snapshot is fresh.
   */
  async refreshProgress(): Promise<{ requested: true }> {
    const base = this.config.hubUrl.replace(/\/+$/, '');
    const url = `${base}/activities/${PROGRESS_TICK_SLUG}/run`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(PROGRESS_TICK_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`progress tick refused by the hub: HTTP ${response.status}`);
        throw new BadGatewayException({ error: 'hub_unavailable' });
      }
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`progress tick refused by the hub: ${message}`);
      throw new BadGatewayException({ error: 'hub_unavailable' });
    }
    return { requested: true };
  }

  /**
   * `DELETE /api/v1/queue/:id/file` (T25.1): removes the torrent from the client **and its payload**
   * from the download dir, then stamps `downloadRemovedAt`.
   *
   * Only a finished row is deletable: an active download has `POST /:id/cancel` for that, and a
   * hardlinked import shares the inode with the library file, so deleting the payload there would
   * delete the library copy too — those are refused with `hardlinked_import` instead of silently
   * destroying the episode. The library file is never touched here: an imported row's copy stays.
   */
  async deleteDownloadFiles(id: string): Promise<void> {
    const item = await this.findOrThrow(id);
    // Only a finished row is deletable. `importing` is included on purpose: the importer may still
    // be copying the payload, so deleting it there would race the copy.
    if (!isTerminalQueueState(item.state)) throw new ConflictException({ error: 'not_terminal' });
    if (this.config.importMode === 'hardlink') {
      throw new ConflictException({ error: 'hardlinked_import' });
    }
    // Deleting twice is a no-op, not an error: the payload is already gone.
    if (item.downloadRemovedAt !== null) return;

    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') throw new ConflictException({ error: 'info_hash_missing' });

    try {
      await this.transmission.removeTorrent(infoHash, true);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    await this.queue.markDownloadRemoved(id, new Date().toISOString());
  }

  /**
   * Domain work of `POST /api/v1/events/download.completed`.
   *
   * Never answers 4xx for a torrent that is not ours: an unknown download is a 200
   * `unknown_download`, otherwise the hub would retry forever. A repeated delivery of an item that
   * already imported is a no-op (`already_imported`) and must not call the importer again.
   *
   * A matching item walks `published|downloading → importing → imported`; an importer rejection or
   * throw leaves it `failed` with the importer's message in `lastError` (T6.2 also writes a
   * blocklist row there). `importing` is accepted so a hub retry after a crash can finish the job.
   * A `cancelled` item is not import-eligible, so its completion answers `not_eligible` and never
   * imports.
   */
  async complete(payload: DownloadCompletedPayload): Promise<CompletionOutcome> {
    const item = await this.resolveDownload(payload);
    if (item === null) return { ok: true, imported: false, reason: 'unknown_download' };

    if (item.state === 'imported') {
      return { ok: true, imported: true, reason: 'already_imported' };
    }
    if (item.state !== 'importing' && !IMPORT_ELIGIBLE_STATES.includes(item.state)) {
      return { ok: true, imported: false, reason: 'not_eligible' };
    }

    let current = item;
    if (current.state !== 'importing') {
      const importing = await this.queue.transition(item.id, 'importing', { lastError: null });
      if (importing === null) return { ok: true, imported: false, reason: 'unknown_download' };
      current = importing;
    }

    try {
      const result = await this.importer.import(current, payload);
      if (!result.imported) {
        await this.queue.transition(item.id, 'failed', { lastError: IMPORT_FAILED });
        return { ok: true, imported: false, reason: 'import_failed' };
      }
      await this.queue.transition(item.id, 'imported', { lastError: null });
      return { ok: true, imported: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`import of download ${item.id} failed: ${message}`);
      await this.queue.transition(item.id, 'failed', {
        lastError: message === '' ? IMPORT_FAILED : message,
      });
      return { ok: true, imported: false, reason: 'import_failed' };
    }
  }

  /**
   * Domain work of `POST /api/v1/events/subtitle.status` (T26.1).
   *
   * The delivery names a file, never a download: the translator only knows the path it worked on.
   * The path is resolved to the `episode_files` row (exact, else by basename — the translator may
   * see the library under another mount), that row names the episode, and the newest queue row
   * covering that episode is the one the queue screen shows (the same rule
   * `GET …/episodes/:season/:number/download` uses, so the two can never disagree).
   *
   * Everything that does not resolve still answers 200 with `recorded:false`: the hub retries a
   * non-2xx forever, and a file the tracker never imported is not an error it could fix by trying
   * again.
   */
  async recordSubtitleStatus(payload: SubtitleStatusPayload): Promise<SubtitleStatusOutcome> {
    if (payload === null || typeof payload !== 'object') return { ok: true, recorded: false };

    const status = typeof payload.status === 'string' ? payload.status.trim() : '';
    const file = (
      typeof payload.file === 'string'
        ? payload.file
        : typeof payload.path === 'string'
          ? payload.path
          : ''
    ).trim();
    if (status === '' || file === '') return { ok: true, recorded: false };

    const episode = await this.queue.findEpisodeByFile(file);
    if (episode === null) return { ok: true, recorded: false };

    const downloads = await this.queue.listBySeriesWithContext(episode.seriesId);
    const match = findEpisodeDownload(downloads, episode.season, episode.number);
    if (match === null) return { ok: true, recorded: false };

    await this.queue.recordTranslation({
      downloadId: match.item.id,
      status,
      reason: payload.reason ?? null,
      file,
      at: new Date().toISOString(),
    });
    return { ok: true, recorded: true };
  }

  /**
   * `download_id` when the payload carries one, otherwise the infohash (Transmission upper-case,
   * feeds lower-case — compared through `normaliseInfoHash`). The most recent match wins so a
   * re-grab of the same hash resolves the live item, not the historical one.
   */
  private async resolveDownload(payload: DownloadCompletedPayload): Promise<QueueItem | null> {
    if (payload === null || typeof payload !== 'object') return null;

    const downloadId = typeof payload.download_id === 'string' ? payload.download_id.trim() : '';
    if (downloadId !== '') return this.queue.findById(downloadId);

    // The contracts example says `hash`; the transmission producer field map (`events.json`) emits
    // `info_hash`. Accept both so the same subscriber works against either producer shape.
    const reported =
      typeof payload.hash === 'string'
        ? payload.hash
        : typeof payload.info_hash === 'string'
          ? payload.info_hash
          : '';
    const hash = normaliseInfoHash(reported);
    if (hash === '') return null;

    // `list` is newest-first, so the first matching row is the live item, not the historical one.
    const items = await this.queue.list();
    for (const candidate of items) {
      if (candidate.infoHash !== null && normaliseInfoHash(candidate.infoHash) === hash) {
        return candidate;
      }
    }
    return null;
  }

  private async findOrThrow(id: string): Promise<QueueItem> {
    const item = await this.queue.findById(id);
    if (item === null) throw new NotFoundException({ error: 'not_found' });
    return item;
  }

  /**
   * The infohash to hand to the client, or 409 `info_hash_missing`. Reusing the reason the files and
   * payload routes already answer keeps one vocabulary for "this row cannot name a torrent".
   */
  private requireInfoHash(item: QueueItem): string {
    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') throw new ConflictException({ error: 'info_hash_missing' });
    return infoHash;
  }

  /**
   * Refuses a pause when the player's own client is carrying this torrent (T43).
   *
   * The player has a second torrent client (T36/T37): the queue row was published to Transmission,
   * and a `watch` request may have handed the same magnet to the player, which downloads it on its
   * own. `torrent-stop` would then stop the tracker's copy while the video kept coming from the
   * player, so the honest answer is 409 `player_side_download`.
   *
   * The player is optional and best-effort: a player that is off, not configured or unreachable
   * cannot make the pause fail, because the queue must work on such a stack. A refusal is logged
   * once, and the row is pausable as before.
   */
  private async refusePlayerSide(infoHash: string): Promise<void> {
    if (this.player === null) return;

    let torrents: Awaited<ReturnType<PlayerPort['listTorrents']>>;
    try {
      torrents = await this.player.listTorrents();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`could not ask the player which torrents it carries: ${message}`);
      return;
    }

    const wanted = normaliseInfoHash(infoHash);
    const carried = torrents.some((torrent) => normaliseInfoHash(torrent.hash) === wanted);
    if (carried) throw new ConflictException({ error: PLAYER_SIDE_DOWNLOAD });
  }

  /** `download.queued` for a retry; a deleted release degrades to the queue row's own data. */
  private queuedPayload(
    item: QueueItem,
    release: Release | null,
    seriesTitle: string,
  ): DownloadQueuedPayload {
    const parsed: ParsedReleaseData = release?.parsed ?? {};
    const dir = inPlaceDirectory(this.config, seriesTitle);
    return {
      download_id: item.id,
      title: release?.title ?? seriesTitle,
      magnet: item.magnet,
      torrent_url: item.torrentUrl,
      info_hash: item.infoHash,
      series_id: item.seriesId,
      series_title: seriesTitle,
      ...(dir === undefined ? {} : { dir }),
      season: item.season,
      episodes: [...item.episodes],
      narrow_to_episodes: narrowsToEpisodes(item.episodes, parsed),
      indexer: release?.indexer ?? 'unknown',
      size: release?.size ?? 0,
      quality: qualityOf(parsed),
    };
  }

  /**
   * Best-effort republish: the queue row is already durable, so a hub outage becomes `eventId:null`
   * (and `lastError` on the audit row) instead of a 5xx that would leave the retry half-applied.
   */
  private async publishQueued(
    item: QueueItem,
    release: Release | null,
    seriesTitle: string,
  ): Promise<PublishResult> {
    try {
      return await this.publisher.publish(
        'download.queued',
        this.queuedPayload(item, release, seriesTitle),
        { idempotencyKey: item.id },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`could not republish download.queued for ${item.id}: ${message}`);
      return { eventId: null, status: 0 };
    }
  }
}

/** Unknown `?state=` is a 400, never a silent empty list. */
const requireQueueState = (value: string): QueueState => {
  if (!isQueueState(value)) {
    throw new BadRequestException(`state must be one of ${QUEUE_STATES.join(', ')}`);
  }
  return value;
};

/**
 * A bounded integer query value: missing/non-numeric answers the default, everything else is
 * clamped into the inclusive range. Used by the swap feed (T28.3).
 */
const clampQuery = (
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

const qualityOf = (parsed: ParsedReleaseData): string | null => {
  const resolution = parsed.resolution;
  return typeof resolution === 'string' && resolution !== '' ? resolution : null;
};
