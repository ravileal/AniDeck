import { Inject, Injectable, Logger } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anideck-domain';
import { QUEUE_REPOSITORY, RELEASE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository, ReleaseRepository } from '../db/ports.js';
import type { DownloadSwap, QueueItem } from '../db/types.js';
import { ReleasesService } from '../releases/releases.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import {
  providesEpisode,
  selectBestReleaseForEpisode,
  selectBestReleaseForEpisodeCoverage,
  type SelectableRelease,
} from '../series/series.selection.js';
import { isBadHealth } from './dto/torrent-health.dto.js';
import type { BadTorrentHealthVerdict, TorrentHealth } from './dto/torrent-health.dto.js';
import { GrabService } from './grab.service.js';
import { isStalledDownload } from './torrent-watchdog.rows.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';

/** `last_error` of a row whose chain exhausted its swaps (T28.3). */
export const NO_HEALTHY_PEERS = 'no_healthy_peers';

/** `last_error` prefix of a row the watchdog replaced (the suffix is the verdict). */
export const TORRENT_SWAPPED = 'torrent_swapped';

/** Options for the coverage-aware swap path (Task 4). */
export interface CoverageSwapOptions {
  /** The coverage failure reason (e.g., 'pack_missing_episode:8'). */
  coverageReason: string;
  /** The download id of the row being replaced, so the fallback grab skips it in already_active check. */
  excludeDownloadId: string;
  /** When true, fail the row instead of keeping the torrent when no candidate is found. */
  failOnNoCandidate: boolean;
}

/** Options for the stall-aware swap path (progress-based fallback). */
export interface StallSwapOptions {
  /** The stall reason (e.g., 'torrent_stalled:45%_60s'). */
  stallReason: string;
  /** The download id of the row being replaced, so the fallback grab skips it in already_active check. */
  excludeDownloadId: string;
  /** When true, fail the row instead of keeping the torrent when no candidate is found. */
  failOnNoCandidate: boolean;
}

/** A candidate release plus the episodes of the dropped row it can actually serve. */
interface Candidate {
  release: ReleaseDto;
  episodes: number[];
}

/**
 * The only writer of a swap (T28.3).
 *
 * The watchdog decides *when* (strikes, min age, chain cap); this service performs the ordered
 * effects, and the order is the contract:
 *
 * 1. Pick the best remaining candidate for the row's episodes, excluding the current hash and every
 *    hash the blocklist already refuses. Stored rows first; one refresh only when nothing usable is
 *    stored, exactly like `AiringGrabService`.
 * 2. Grab through `GrabService` — never a second row writer — carrying the chain fields so the new
 *    row knows where it came from.
 * 3. Only with a replacement in flight: `removeTorrent(hash, true)` (best effort — a failure is
 *    logged and never aborts), mark the dropped row `swapped` and append the swap row.
 * 4. No candidate, no healthier candidate, or a grab throw (S56): KEEP the current torrent and
 *    row untouched and answer `null`. No removal, no transition, no swap row — the item is never
 *    failed for lack of an alternative, the swap cap counts only real swaps, and the watchdog
 *    keeps probing the row it already has.
 *
 * Step 2 deliberately does **not** blocklist the dropped hash (T39): "no peers right now" is
 * transient — the peers come back — and the old `no_healthy_peers` row turned a few bad minutes into
 * a permanent `409 release_blocked`. What stops the loop is the chain: the swap table caps it at
 * `TORRENT_WATCHDOG_MAX_SWAPS`, and `pick` already excludes a hash the blocklist holds for a
 * non-transient reason (an import failure).
 *
 * The service never throws for a hub/grab problem it can record: a swap that cannot complete is
 * still a fact the notification feed must show.
 */
@Injectable()
export class TorrentSwapService {
  private readonly logger = new Logger(TorrentSwapService.name);

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releaseRows: ReleaseRepository,
    @Inject(ReleasesService) private readonly releases: ReleasesService,
    @Inject(GrabService) private readonly grabs: GrabService,
    @Inject(TRANSMISSION_PORT) private readonly transmission: TransmissionPort,
  ) {}

  async swap(item: QueueItem, health: TorrentHealth): Promise<DownloadSwap | null> {
    if (!isBadHealth(health) && !isStalledDownload(health)) {
      throw new Error(`torrent swap requires a bad verdict (got "${health.verdict}")`);
    }
    // A stalled download the probe still calls healthy swaps under the `idle` reason (S56).
    const reason: BadTorrentHealthVerdict = isBadHealth(health) ? health.verdict : 'idle';
    const now = new Date().toISOString();
    const from = await this.provenance(item);

    const candidate = await this.pick(item, health);
    if (candidate === null) {
      this.logger.warn(
        `no usable candidate for series ${item.seriesId} episodes ${item.episodes.join(',')}; ` +
          `keeping download ${item.id} and its torrent`,
      );
      return null;
    }

    const chainId = item.chainId ?? item.id;
    try {
      const outcome = await this.grabs.grab(
        { releaseId: candidate.release.id, episodes: candidate.episodes },
        {
          chainId,
          swapIndex: (item.swapIndex ?? 0) + 1,
          swapReason: reason,
        },
      );

      // `grab` dedupes by release: the next candidate may already be in flight, and then it answers
      // that live row instead of creating one. Adopting it keeps the chain whole — the history must
      // not stop at the torrent that was dropped.
      const next =
        (await this.queue.adoptIntoChain(outcome.item.id, {
          chainId,
          swapIndex: (item.swapIndex ?? 0) + 1,
          swapReason: reason,
        })) ?? outcome.item;

      // Only now that a replacement is in flight is the dropped payload removed, best effort (T39:
      // no blocklist row either — a transient absence of peers is never a permanent refusal).
      if (item.infoHash !== null && item.infoHash.trim() !== '') {
        await this.removeTorrent(item.infoHash);
      }
      await this.queue.transition(item.id, 'swapped', {
        lastError: `${TORRENT_SWAPPED}:${reason}`,
      });
      this.logger.log(
        `swapped download ${item.id} (${reason}) for ${next.id} ` +
          `on release ${candidate.release.id}`,
      );

      return this.queue.recordSwap({
        downloadId: item.id,
        nextDownloadId: next.id,
        seriesId: item.seriesId,
        season: item.season,
        episodes: [...item.episodes],
        fromInfoHash: item.infoHash,
        fromTitle: from.title,
        fromIndexer: from.indexer,
        toInfoHash: candidate.release.infoHash,
        toTitle: candidate.release.title,
        toIndexer: candidate.release.indexer,
        reason,
        details: detailsOf(health),
        createdAt: now,
      });
    } catch (error) {
      this.logger.warn(`could not grab a replacement for download ${item.id}: ${describe(error)}`);
      return null;
    }
  }

  /**
   * Coverage-aware swap (Task 4): used when a row's torrent cannot serve the episodes it claims.
   * Unlike the health-based swap, this path:
   * - Does NOT check health verdicts; the coverage failure is definitive.
   * - Passes `excludeDownloadId` so the fallback grab skips the row being replaced.
   * - When `failOnNoCandidate` is true, transitions the row to `failed` with the coverage reason
   *   instead of keeping the torrent (the coverage failure is definitive, not transient).
   * - Does NOT blocklist the dropped hash (T39: transient absence of episodes is never a permanent refusal).
   */
  async swapForCoverage(
    item: QueueItem,
    options: CoverageSwapOptions,
  ): Promise<DownloadSwap | null> {
    const { coverageReason, excludeDownloadId, failOnNoCandidate } = options;
    const now = new Date().toISOString();
    const from = await this.provenance(item);

    const candidate = await this.pickForCoverage(item);
    if (candidate === null) {
      if (failOnNoCandidate) {
        this.logger.warn(
          `no usable candidate for series ${item.seriesId} episodes ${item.episodes.join(',')}; ` +
            `failing download ${item.id} with coverage reason: ${coverageReason}`,
        );
        await this.queue.transition(item.id, 'failed', { lastError: coverageReason });
        return null;
      }
      this.logger.warn(
        `no usable candidate for series ${item.seriesId} episodes ${item.episodes.join(',')}; ` +
          `keeping download ${item.id} and its torrent`,
      );
      return null;
    }

    const chainId = item.chainId ?? item.id;
    try {
      const outcome = await this.grabs.grab(
        { releaseId: candidate.release.id, episodes: candidate.episodes },
        {
          chainId,
          swapIndex: (item.swapIndex ?? 0) + 1,
          swapReason: coverageReason,
          excludeDownloadId,
        },
      );

      const next =
        (await this.queue.adoptIntoChain(outcome.item.id, {
          chainId,
          swapIndex: (item.swapIndex ?? 0) + 1,
          swapReason: coverageReason,
        })) ?? outcome.item;

      // Remove the old torrent entry-only (deleteLocalData: false — payload stays as cache).
      if (item.infoHash !== null && item.infoHash.trim() !== '') {
        await this.removeTorrent(item.infoHash, false);
      }
      await this.queue.transition(item.id, 'swapped', {
        lastError: `${TORRENT_SWAPPED}:${coverageReason}`,
      });
      this.logger.log(
        `swapped download ${item.id} (${coverageReason}) for ${next.id} ` +
          `on release ${candidate.release.id}`,
      );

      return this.queue.recordSwap({
        downloadId: item.id,
        nextDownloadId: next.id,
        seriesId: item.seriesId,
        season: item.season,
        episodes: [...item.episodes],
        fromInfoHash: item.infoHash,
        fromTitle: from.title,
        fromIndexer: from.indexer,
        toInfoHash: candidate.release.infoHash,
        toTitle: candidate.release.title,
        toIndexer: candidate.release.indexer,
        reason: coverageReason,
        details: { coverageReason },
        createdAt: now,
      });
    } catch (error) {
      this.logger.warn(`could not grab a replacement for download ${item.id}: ${describe(error)}`);
      if (failOnNoCandidate) {
        await this.queue.transition(item.id, 'failed', { lastError: coverageReason });
      }
      return null;
    }
  }

  /**
   * Stall-aware swap (progress-based fallback): used when a healthy torrent shows no download
   * progress for the configured stall threshold and is below 90%.
   * Unlike the health-based swap, this path:
   * - Does NOT check health verdicts; the stall is definitive.
   * - Passes `excludeDownloadId` so the fallback grab skips the row being replaced.
   * - When `failOnNoCandidate` is true, transitions the row to `failed` with the stall reason.
   * - Does NOT blocklist the dropped hash (transient stall is never a permanent refusal).
   */
  async swapForStall(item: QueueItem, options: StallSwapOptions): Promise<DownloadSwap | null> {
    const { stallReason, excludeDownloadId, failOnNoCandidate } = options;
    const now = new Date().toISOString();
    const from = await this.provenance(item);

    const candidate = await this.pickForCoverage(item); // Same candidate selection as coverage
    if (candidate === null) {
      if (failOnNoCandidate) {
        this.logger.warn(
          `no usable candidate for series ${item.seriesId} episodes ${item.episodes.join(',')}; ` +
            `failing download ${item.id} with stall reason: ${stallReason}`,
        );
        await this.queue.transition(item.id, 'failed', { lastError: stallReason });
        return null;
      }
      this.logger.warn(
        `no usable candidate for series ${item.seriesId} episodes ${item.episodes.join(',')}; ` +
          `keeping download ${item.id} and its torrent`,
      );
      return null;
    }

    const chainId = item.chainId ?? item.id;
    try {
      const outcome = await this.grabs.grab(
        { releaseId: candidate.release.id, episodes: candidate.episodes },
        {
          chainId,
          swapIndex: (item.swapIndex ?? 0) + 1,
          swapReason: stallReason,
          excludeDownloadId,
        },
      );

      const next =
        (await this.queue.adoptIntoChain(outcome.item.id, {
          chainId,
          swapIndex: (item.swapIndex ?? 0) + 1,
          swapReason: stallReason,
        })) ?? outcome.item;

      // Remove the old torrent entry-only (deleteLocalData: false — payload stays as cache).
      if (item.infoHash !== null && item.infoHash.trim() !== '') {
        await this.removeTorrent(item.infoHash);
      }
      await this.queue.transition(item.id, 'swapped', {
        lastError: `${TORRENT_SWAPPED}:${stallReason}`,
      });
      this.logger.log(
        `swapped download ${item.id} (${stallReason}) for ${next.id} ` +
          `on release ${candidate.release.id}`,
      );

      return this.queue.recordSwap({
        downloadId: item.id,
        nextDownloadId: next.id,
        seriesId: item.seriesId,
        season: item.season,
        episodes: [...item.episodes],
        fromInfoHash: item.infoHash,
        fromTitle: from.title,
        fromIndexer: from.indexer,
        toInfoHash: candidate.release.infoHash,
        toTitle: candidate.release.title,
        toIndexer: candidate.release.indexer,
        reason: stallReason,
        details: { stallReason },
        createdAt: now,
      });
    } catch (error) {
      this.logger.warn(`could not grab a replacement for download ${item.id}: ${describe(error)}`);
      if (failOnNoCandidate) {
        await this.queue.transition(item.id, 'failed', { lastError: stallReason });
      }
      return null;
    }
  }

  /**
   * Pick the best candidate for a coverage failure.
   * Unlike the health-based pick, this does NOT check health verdicts — any candidate
   * that covers the episodes and isn't blocked is acceptable. The selection rule still
   * applies (verdict, score, seeders, fetchedAt, id).
   */
  private async pickForCoverage(item: QueueItem): Promise<Candidate | null> {
    const blocked = await this.queue.listBlockedInfoHashes(item.seriesId);
    const excluded = new Set(blocked.map(normaliseInfoHash));
    if (item.infoHash !== null && item.infoHash.trim() !== '') {
      excluded.add(normaliseInfoHash(item.infoHash));
    }

    const stored = await this.releases.list(item.seriesId, { refresh: false });
    const fromStored = chooseForCoverage(stored, item.episodes, excluded);
    if (fromStored !== null) return fromStored;

    try {
      const refreshed = await this.releases.list(item.seriesId, { refresh: true });
      return chooseForCoverage(refreshed, item.episodes, excluded);
    } catch (error) {
      this.logger.warn(
        `release refresh failed while swapping for coverage download ${item.id}: ${describe(error)}`,
      );
      return null;
    }
  }

  /** Step 1: best-effort payload removal; a dead client must not cancel the swap. */
  private async removeTorrent(infoHash: string, deleteLocalData = true): Promise<void> {
    try {
      await this.transmission.removeTorrent(infoHash, deleteLocalData);
    } catch (error) {
      this.logger.warn(`could not remove torrent ${infoHash} before the swap: ${describe(error)}`);
    }
  }

  /** Step 1: stored rows, then one refresh when nothing usable is stored. */
  private async pick(item: QueueItem, health: TorrentHealth): Promise<Candidate | null> {
    const blocked = await this.queue.listBlockedInfoHashes(item.seriesId);
    const excluded = new Set(blocked.map(normaliseInfoHash));
    if (item.infoHash !== null && item.infoHash.trim() !== '') {
      excluded.add(normaliseInfoHash(item.infoHash));
    }

    const stored = await this.releases.list(item.seriesId, { refresh: false });
    const fromStored = choose(stored, item.episodes, excluded, health);
    if (fromStored !== null) return fromStored;

    try {
      const refreshed = await this.releases.list(item.seriesId, { refresh: true });
      return choose(refreshed, item.episodes, excluded, health);
    } catch (error) {
      this.logger.warn(
        `release refresh failed while swapping download ${item.id}: ${describe(error)}`,
      );
      return null;
    }
  }

  /** The dropped row's display facts; its release may already be gone (FK SET NULL). */
  private async provenance(item: QueueItem): Promise<{ title: string; indexer: string | null }> {
    const release =
      item.releaseId === null ? null : await this.releaseRows.findById(item.releaseId);
    return {
      title: release?.title ?? `download ${item.id}`,
      indexer: release?.indexer ?? null,
    };
  }
}

/**
 * Shared logic for picking a candidate release for a set of episodes.
 * The lowest episode that still has a candidate decides the release.
 */
const pickCandidate = (
  releases: readonly ReleaseDto[],
  episodes: readonly number[],
  excluded: ReadonlySet<string>,
  selector: (usable: readonly SelectableRelease[], episode: number) => SelectableRelease | null,
): Candidate | null => {
  const usable = releases.filter(
    (release) => release.infoHash === null || !excluded.has(normaliseInfoHash(release.infoHash)),
  ) as unknown as readonly SelectableRelease[];
  const ordered = [...new Set(episodes)].sort((left, right) => left - right);

  for (const episode of ordered) {
    const release = selector(usable, episode);
    if (release === null) continue;
    const covered = ordered.filter((number) => providesEpisode(release, number));
    return { release: release as ReleaseDto, episodes: covered.length === 0 ? [episode] : covered };
  }
  return null;
};

/**
 * One candidate for a coverage failure, using the single selection rule WITHOUT health checks.
 * The lowest episode that still has a candidate decides the release; the grabbed episode list is
 * the subset of the row's own list the release really provides. A release whose infohash is
 * excluded is never an option.
 * Uses coverage-aware selection that doesn't filter by verdict.
 */
const chooseForCoverage = (
  releases: readonly ReleaseDto[],
  episodes: readonly number[],
  excluded: ReadonlySet<string>,
): Candidate | null =>
  pickCandidate(
    releases,
    episodes,
    excluded,
    (usable, episode) =>
      selectBestReleaseForEpisodeCoverage(
        usable as unknown as readonly SelectableRelease[],
        episode,
      ) as ReleaseDto | null,
  );

/**
 * One candidate for the dropped row's episodes, using the single selection rule.
 *
 * The lowest episode that still has a candidate decides the release; the grabbed episode list is
 * the subset of the row's own list the release really provides (a pack covers several, a
 * single-episode release only the one). A release whose infohash is excluded is never an option.
 */
const choose = (
  releases: readonly ReleaseDto[],
  episodes: readonly number[],
  excluded: ReadonlySet<string>,
  health: TorrentHealth,
): Candidate | null =>
  pickCandidate(releases, episodes, excluded, (usable, episode) =>
    bestForEpisode(usable as unknown as readonly ReleaseDto[], episode, health),
  );

/**
 * The best release for one episode that also beats the current torrent's health (S56).
 *
 * The single selection rule still ranks; this walk only passes over winners that do not beat
 * the current health, never re-scoring them here.
 */
const bestForEpisode = (
  usable: readonly ReleaseDto[],
  episode: number,
  health: TorrentHealth,
): ReleaseDto | null => {
  const rejected = new Set<number>();
  for (;;) {
    const pool = usable.filter((release) => !rejected.has(release.id));
    const selected = selectBestReleaseForEpisode(pool, episode);
    if (selected === null) return null;
    const release = pool.find((row) => row.id === selected.id);
    if (release === undefined) return null;
    if (beatsCurrentHealth(release, health)) return release;
    rejected.add(release.id);
  }
};

/** Seeds the current torrent's trackers actually reported; `null` when no tracker answered (`-1`). */
const knownTrackerSeeds = (health: TorrentHealth): number | null => {
  const known = health.trackers.filter((tracker) => tracker.seeds >= 0);
  return known.length === 0 ? null : known.reduce((sum, tracker) => sum + tracker.seeds, 0);
};

/**
 * Whether replacing the current torrent with this candidate is a health improvement (S56).
 *
 * A `no_peers`/`missing`/`stopped` torrent has no usable swarm, so any covering candidate wins.
 * An `idle`/stalled one still has seeds but is not moving: the candidate must prove itself
 * healthier — feed seeders strictly above the tracker seeds the current torrent reports (any
 * known positive count when no tracker answered; an unknown feed count never proves it).
 */
const beatsCurrentHealth = (release: ReleaseDto, health: TorrentHealth): boolean => {
  if (['no_peers', 'missing', 'stopped'].includes(health.verdict)) return true;
  if (release.seeders === null) return false;
  const known = knownTrackerSeeds(health);
  return known === null ? release.seeders > 0 : release.seeders > known;
};

/** The probe facts the swap row keeps; the feed shows the first three (T28.3). */
const detailsOf = (health: TorrentHealth): Record<string, unknown> => ({
  verdict: health.verdict,
  peersConnected: health.peersConnected,
  trackers: health.trackers,
  ageSeconds: health.ageSeconds,
  idleSeconds: health.idleSeconds,
  reason: health.reason,
});

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
