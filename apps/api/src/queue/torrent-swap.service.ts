import { Inject, Injectable, Logger } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import { QUEUE_REPOSITORY, RELEASE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository, ReleaseRepository } from '../db/ports.js';
import type { DownloadSwap, QueueItem } from '../db/types.js';
import { ReleasesService } from '../releases/releases.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import { providesEpisode, selectBestReleaseForEpisode } from '../series/series.selection.js';
import { isBadTorrentHealthVerdict } from './dto/torrent-health.dto.js';
import type { BadTorrentHealthVerdict, TorrentHealth } from './dto/torrent-health.dto.js';
import { GrabService } from './grab.service.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';

/** `last_error` of a row whose chain exhausted its swaps (T28.3). */
export const NO_HEALTHY_PEERS = 'no_healthy_peers';

/** `last_error` prefix of a row the watchdog replaced (the suffix is the verdict). */
export const TORRENT_SWAPPED = 'torrent_swapped';

/** The reason recorded when no candidate could replace the dropped torrent. */
export const NO_CANDIDATE = 'no_candidate';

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
 * 1. `removeTorrent(hash, true)` — the payload is useless whether or not the client answers, so a
 *    failure is logged and never aborts.
 * 2. Blocklist the dropped infohash (`no_healthy_peers`) — the existing table and the rejection the
 *    grab layer already reads, so neither the airing scan nor a manual grab can take it again.
 * 3. Pick the best remaining candidate for the row's episodes, excluding the current hash and every
 *    blocked one. Stored rows first; one refresh only when nothing usable is stored, exactly like
 *    `AiringGrabService`.
 * 4. Grab through `GrabService` — never a second row writer — carrying the chain fields so the new
 *    row knows where it came from, then mark the dropped row `swapped` and append the swap row.
 * 5. No candidate (or a grab throw): mark the dropped row `failed` with `no_healthy_peers` and
 *    still append the swap row with `next_download_id = NULL` and `reason = 'no_candidate'`. The
 *    episodes stay due for the airing scan, and the blocklist keeps the dead hash out.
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

  async swap(item: QueueItem, health: TorrentHealth): Promise<DownloadSwap> {
    if (!isBadTorrentHealthVerdict(health.verdict)) {
      throw new Error(`torrent swap requires a bad verdict (got "${health.verdict}")`);
    }
    const reason: BadTorrentHealthVerdict = health.verdict;
    const now = new Date().toISOString();
    const from = await this.provenance(item);

    if (item.infoHash !== null && item.infoHash.trim() !== '') {
      await this.removeTorrent(item.infoHash);
      await this.block(item, now);
    }

    const candidate = await this.pick(item);
    if (candidate === null) {
      this.logger.warn(
        `no candidate for series ${item.seriesId} episodes ${item.episodes.join(',')}; ` +
          `marking download ${item.id} failed`,
      );
      return this.fail(item, health, from, now);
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
      return this.fail(item, health, from, now);
    }
  }

  /** Step 1: best-effort payload removal; a dead client must not cancel the swap. */
  private async removeTorrent(infoHash: string): Promise<void> {
    try {
      await this.transmission.removeTorrent(infoHash, true);
    } catch (error) {
      this.logger.warn(`could not remove torrent ${infoHash} before the swap: ${describe(error)}`);
    }
  }

  /** Step 2: the existing blocklist table, one row per hash. */
  private async block(item: QueueItem, at: string): Promise<void> {
    if (item.infoHash === null) return;
    await this.queue.blockInfoHash({
      infoHash: item.infoHash,
      seriesId: item.seriesId,
      releaseId: item.releaseId,
      reason: NO_HEALTHY_PEERS,
      at,
    });
  }

  /** Step 3: stored rows, then one refresh when nothing usable is stored. */
  private async pick(item: QueueItem): Promise<Candidate | null> {
    const blocked = await this.queue.listBlockedInfoHashes(item.seriesId);
    const excluded = new Set(blocked.map(normaliseInfoHash));
    if (item.infoHash !== null && item.infoHash.trim() !== '') {
      excluded.add(normaliseInfoHash(item.infoHash));
    }

    const stored = await this.releases.list(item.seriesId, { refresh: false });
    const fromStored = choose(stored, item.episodes, excluded);
    if (fromStored !== null) return fromStored;

    try {
      const refreshed = await this.releases.list(item.seriesId, { refresh: true });
      return choose(refreshed, item.episodes, excluded);
    } catch (error) {
      this.logger.warn(
        `release refresh failed while swapping download ${item.id}: ${describe(error)}`,
      );
      return null;
    }
  }

  /** Step 5: failed + a `no_candidate` swap row, never an orphan (the row always exists). */
  private async fail(
    item: QueueItem,
    health: TorrentHealth,
    from: { title: string; indexer: string | null },
    at: string,
  ): Promise<DownloadSwap> {
    await this.queue.transition(item.id, 'failed', { lastError: NO_HEALTHY_PEERS });
    const verdictReason = isBadTorrentHealthVerdict(health.verdict) ? health.verdict : 'no_peers';
    return this.queue.recordSwap({
      downloadId: item.id,
      nextDownloadId: null,
      seriesId: item.seriesId,
      season: item.season,
      episodes: [...item.episodes],
      fromInfoHash: item.infoHash,
      fromTitle: from.title,
      fromIndexer: from.indexer,
      toInfoHash: null,
      toTitle: null,
      toIndexer: null,
      reason: NO_CANDIDATE,
      details: { ...detailsOf(health), verdict: verdictReason },
      createdAt: at,
    });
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
): Candidate | null => {
  const usable = releases.filter(
    (release) => release.infoHash === null || !excluded.has(normaliseInfoHash(release.infoHash)),
  );
  const ordered = [...new Set(episodes)].sort((left, right) => left - right);

  for (const episode of ordered) {
    const selected = selectBestReleaseForEpisode(usable, episode);
    if (selected === null) continue;
    const release = usable.find((row) => row.id === selected.id);
    if (release === undefined) continue;
    const covered = ordered.filter((number) => providesEpisode(release, number));
    return { release, episodes: covered.length === 0 ? [episode] : covered };
  }
  return null;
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
