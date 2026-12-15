/**
 * Queue lifecycle transitions (T4.3, T25.1, T31.1, T43): retry, cancel, the download-client
 * operations and the retry's `download.queued` republish.
 *
 * Retry ordering is deliberate: the row moves `failed → queued` **before** `download.queued` is
 * republished. The subscriber answers `200 not_eligible` for a `failed` item, so publishing first
 * would let the hub mark a delivery as done that can never import. The event id is appended as a
 * second, DB-only `queued → queued` transition row (the same audit trick the grab uses), because
 * the repository cannot amend the row it just wrote.
 */
import { BadGatewayException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { CANCELLED_BY_USER, normaliseInfoHash } from '@ravileal/anideck-domain';
import type { PublishResult } from '@ravileal/anideck-event-hub';
import type { QueueItem, Release } from '../db/types.js';
import { isActiveQueueState, isDismissableQueueState, isTerminalQueueState } from '../db/types.js';
import type { PlayerPort } from '../player/player.port.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { HUB_UNAVAILABLE } from './grab.service.js';
import { PLAYER_SIDE_DOWNLOAD } from './queue.contracts.js';
import type { DetailReader, QueueLifecycleDeps } from './queue.ports.js';
import { buildQueuedPayload } from './queue.payload.js';
import { TransmissionUnavailableError } from './transmission.client.js';
import { activeEpisodesForHash, activeRowsForHash } from './active-episodes.js';
import type { TorrentFile } from './transmission.port.js';
import { selectedFileIndices } from './transmission.wanted.js';
import type { EpisodeFileTarget } from './transmission.wanted.js';

/**
 * Indices of the torrent files the siblings still want: one file per (sibling season, episode),
 * resolved by the shared name→episode matcher (`transmission.wanted.ts`).
 */
const wantedFileIndices = (
  files: readonly TorrentFile[],
  targets: readonly EpisodeFileTarget[],
): number[] => selectedFileIndices(files, targets).indices;

export class QueueLifecycleService {
  private readonly logger = new Logger(QueueLifecycleService.name);

  constructor(
    private readonly deps: QueueLifecycleDeps,
    private readonly detail: DetailReader,
  ) {}

  /**
   * `POST /api/v1/queue/:id/retry` — only from `failed`, 409 otherwise. `attempts` grows by one,
   * `lastError` is cleared, and `download.queued` is republished with the SAME idempotency key
   * (`download_id`): the hub deduplicates globally, so the retry never creates a second event row.
   */
  async retry(id: string): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (item.state !== 'failed') throw new ConflictException({ error: 'not_failed' });

    const release =
      item.releaseId === null ? null : await this.deps.releases.findById(item.releaseId);
    const series = await this.deps.series.findById(item.seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const queued = await this.deps.queue.transition(id, 'queued', {
      bumpAttempts: true,
      lastError: null,
    });
    if (queued === null) throw new NotFoundException({ error: 'not_found' });

    const published = await this.publishQueued(queued, release, series.titleRomaji);
    await this.deps.queue.transition(id, 'queued', {
      eventId: published.eventId,
      lastError: published.eventId === null ? HUB_UNAVAILABLE : null,
    });
    // A retried row is a download in flight again, and the watchdog's clock may be paused (T28.5).
    if (published.eventId !== null) void this.deps.clock.wake();

    return this.detail(id);
  }

  /**
   * `POST /api/v1/queue/:id/cancel` — `queued|published|downloading → cancelled`; terminal states
   * and `importing` answer 409 (T31.1). The transition is written **before** either removal, so a
   * dead client never leaves an active row behind; the torrent goes first, then the library files
   * **attributed to this row** (T65), both best effort. A torrent still shared by a live sibling
   * row is not removed: its wanted files are re-selected to the siblings' episodes (spec 48).
   */
  async cancel(id: string): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (!isActiveQueueState(item.state)) {
      throw new ConflictException({ error: 'not_cancellable' });
    }

    const cancelled = await this.deps.queue.transition(id, 'cancelled', {
      lastError: CANCELLED_BY_USER,
    });
    if (cancelled === null) throw new NotFoundException({ error: 'not_found' });
    // A paused row that is cancelled has no stopped torrent to resume (T43): the marker goes.
    if (cancelled.pausedAt != null) await this.deps.queue.markPaused(id, null);

    await this.removeTorrent(cancelled);
    // T65: the library files this row itself imported, under the same best-effort rule.
    await this.deps.removal(cancelled);

    return this.detail(id);
  }

  /**
   * `POST /api/v1/queue/:id/episodes/:number/cancel` (spec 51): cancels one episode inside a
   * multi-episode item, leaving the item (and its siblings on the same torrent) downloading the
   * rest. The trim is persisted **first**, through the same `setEpisodes` seam the grab extend
   * uses, so the surviving wanted set is recomputed from what the row now names.
   *
   * When the trim empties the item the whole-item `cancel` owns the end — one transition, one
   * entry-only removal, one stamp — and this verb delegates without trimming first, so nothing
   * transitions or removes twice. Guards mirror `cancel`: unknown id 404, a non-active state
   * (terminal or `importing`) 409 `not_cancellable`, an episode the item does not name 409
   * `episode_not_in_item`.
   */
  async cancelEpisode(id: string, episodeNumber: number): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (!isActiveQueueState(item.state)) {
      throw new ConflictException({ error: 'not_cancellable' });
    }
    if (!item.episodes.includes(episodeNumber)) {
      throw new ConflictException({ error: 'episode_not_in_item' });
    }

    const remaining = item.episodes.filter((episode) => episode !== episodeNumber);
    if (remaining.length === 0) return this.cancel(id);

    const trimmed = await this.deps.queue.setEpisodes(id, remaining);
    if (trimmed === null) throw new NotFoundException({ error: 'not_found' });

    await this.reselectAfterTrim(trimmed, remaining);
    await this.deps.removal(trimmed, episodeNumber);

    return this.detail(id);
  }

  /**
   * After the trim, the torrent's wanted set is the surviving episodes of this item plus every
   * active sibling on the same hash. Reuses the sibling re-selection seam (spec 48) with this
   * item's remaining episodes as one more target; a client that cannot answer is one `warn` —
   * the item already answered trimmed and keeps downloading what it names. A siblings read that
   * fails skips the re-selection entirely: selecting the remaining episodes alone would
   * deselect a live sibling's files (spec 51 §3). A paused item stays paused: re-selecting
   * files never starts or stops the torrent.
   */
  private async reselectAfterTrim(item: QueueItem, remaining: readonly number[]): Promise<void> {
    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') return;

    let siblings: QueueItem[];
    try {
      siblings = await this.activeSiblings(item, normaliseInfoHash(infoHash));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `could not read the siblings of download ${item.id} after its episode trim: ${message}`,
      );
      return;
    }
    const targets: EpisodeFileTarget[] = [
      { season: item.season, episodes: remaining },
      ...siblings,
    ];
    await this.reselectForSiblings(item, infoHash, targets);
  }

  /**
   * `DELETE /api/v1/queue/:id` — forgets a `failed`/`cancelled` row and nothing else: torrent,
   * payload and library files stay. Every other state owns a verb (409 `wrong_state`); a second
   * call is 404 `not_found`.
   */
  async dismiss(id: string): Promise<void> {
    if (!isDismissableQueueState((await this.findOrThrow(id)).state)) {
      throw new ConflictException({ error: 'wrong_state' });
    }
    if (await this.deps.queue.deleteById(id)) return;
    throw new NotFoundException({ error: 'not_found' });
  }

  /**
   * Retires this row's torrent from the client. When no other live row shares the infohash the
   * torrent entry goes **without** its payload (`torrent-remove`, `deleteLocalData=false`, spec
   * 50) and the `downloadRemovedAt` stamp lands: the cancelled row's own payload files are
   * unlinked by name right after (T65), and every other file of a pack stays on disk as cache
   * for the next grab. When a sibling is still working on the same hash — same pack grabbed for
   * other episodes — removing it would take the sibling's download too, so the torrent stays
   * and its `files-wanted` is re-selected to the union of the siblings' episodes instead
   * (spec 48). A client that cannot answer is one `warn` line either way: the row already
   * answered `cancelled`, and nothing is stamped that did not happen.
   */
  private async removeTorrent(item: QueueItem): Promise<void> {
    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') return;

    const siblings = await this.activeSiblings(item, normaliseInfoHash(infoHash));
    if (siblings.length > 0) {
      await this.reselectForSiblings(item, infoHash, siblings);
      return;
    }

    try {
      await this.deps.transmission.removeTorrent(infoHash, false);
      await this.deps.queue.markDownloadRemoved(item.id, new Date().toISOString());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`could not remove the torrent of download ${item.id}: ${message}`);
    }
  }

  /**
   * The other rows still working on this torrent: same normalised infohash, any live state
   * (`queued|published|downloading|importing`, paused included — the marker never changes the
   * state). The repository port filters by one state at a time, so the lookup asks once per
   * live state and keeps the hash match here, the same candidate-then-filter shape
   * `findActiveByEpisode` uses. Terminal siblings (`imported|cancelled|failed|swapped`) never
   * appear, so they never block a removal.
   */
  private async activeSiblings(item: QueueItem, normalisedHash: string): Promise<QueueItem[]> {
    const rows = await activeRowsForHash(this.deps.queue, normalisedHash);
    return rows.filter((row) => row.id !== item.id);
  }

  /**
   * With siblings on the torrent, the cancel only narrows what the client downloads: the wanted
   * set becomes the files of the siblings' episodes. A failure here is one `warn` line — the
   * row already answered `cancelled`, the torrent (and the siblings' bytes) stay, and the
   * cancelled row's files simply remain wanted until the torrent finishes or goes.
   */
  private async reselectForSiblings(
    item: QueueItem,
    infoHash: string,
    siblings: readonly EpisodeFileTarget[],
  ): Promise<void> {
    try {
      const files = await this.deps.transmission.listFiles(infoHash);
      await this.deps.transmission.selectFiles(infoHash, wantedFileIndices(files, siblings));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `could not re-select the files of the shared torrent of download ${item.id}: ${message}`,
      );
    }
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
   * The client is called **before** the marker: a 502 keeps `pausedAt:null`, because a marker the
   * client never honoured would make the screen lie. A torrent the client does not have yet is not
   * a failure: a `queued` row may be paused before the executor adds it.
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
      await this.deps.transmission.stopTorrent(infoHash);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    const paused = await this.deps.queue.markPaused(id, new Date().toISOString());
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
      await this.deps.transmission.startTorrent(infoHash);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    const resumed = await this.deps.queue.markPaused(id, null);
    if (resumed === null) throw new NotFoundException({ error: 'not_found' });
    void this.deps.clock.wake();
    return this.detail(id);
  }

  /**
   * `POST /api/v1/queue/:id/jump` (T-jumpq): puts this waiting download at the front of the client's
   * queue (`queue-move-top`) and records the rank. Only an in-flight, not-paused row is jumpable
   * (409 `not_jumpable`), a missing infohash is 409 `info_hash_missing`, and a row already carrying
   * `jumpedAt` is answered as-is: the jump is idempotent.
   */
  async jump(id: string): Promise<QueueItemDto> {
    const item = await this.findOrThrow(id);
    if (!isActiveQueueState(item.state) || item.pausedAt != null) {
      throw new ConflictException({ error: 'not_jumpable' });
    }

    const infoHash = this.requireInfoHash(item);
    if (item.jumpedAt != null) return this.detail(id);

    try {
      await this.deps.transmission.moveToTop(infoHash);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    const jumped = await this.deps.queue.markJumped(id, new Date().toISOString());
    if (jumped === null) throw new NotFoundException({ error: 'not_found' });
    void this.deps.clock.wake();
    return this.detail(id);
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
    if (this.deps.config.importMode === 'hardlink') {
      throw new ConflictException({ error: 'hardlinked_import' });
    }
    // Deleting twice is a no-op, not an error: the payload is already gone.
    if (item.downloadRemovedAt !== null) return;

    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') throw new ConflictException({ error: 'info_hash_missing' });

    try {
      await this.deps.transmission.removeTorrent(infoHash, true);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    await this.deps.queue.markDownloadRemoved(id, new Date().toISOString());
  }

  private async findOrThrow(id: string): Promise<QueueItem> {
    const item = await this.deps.queue.findById(id);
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
    if (this.deps.player === null) return;

    let torrents: Awaited<ReturnType<PlayerPort['listTorrents']>>;
    try {
      torrents = await this.deps.player.listTorrents();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`could not ask the player which torrents it carries: ${message}`);
      return;
    }

    const wanted = normaliseInfoHash(infoHash);
    const carried = torrents.some((torrent) => normaliseInfoHash(torrent.hash) === wanted);
    if (carried) throw new ConflictException({ error: PLAYER_SIDE_DOWNLOAD });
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
      const activeEpisodes = await activeEpisodesForHash(
        this.deps.queue,
        item.infoHash,
        item.season,
      );
      return await this.deps.publisher.publish(
        'download.queued',
        buildQueuedPayload(this.deps.config, item, release, seriesTitle, activeEpisodes),
        { idempotencyKey: item.id },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`could not republish download.queued for ${item.id}: ${message}`);
      return { eventId: null, status: 0 };
    }
  }
}
