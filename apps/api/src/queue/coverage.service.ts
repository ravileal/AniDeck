import { Inject, Injectable, Logger } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anideck-domain';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { activeEpisodesForHash, activeRowsForHash } from './active-episodes.js';
import { classifyCoverage, coverageReason } from './pack-coverage.js';
import type { EpisodeFileTarget } from './transmission.wanted.js';
import { torrentBasename } from './transmission.wanted.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';
import { TorrentSwapService, type CoverageSwapOptions } from './torrent-swap.service.js';

/**
 * What `checkRow` decided about one row's torrent. `reason` is the legible failure string
 * (`pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`), absent for `ok`/`not_ready`.
 */
export interface CoverageOutcome {
  readonly status: 'ok' | 'not_ready' | 'failed' | 'ambiguous';
  readonly reason?: string;
}

/**
 * The coverage pass (plan `2026-12-22-pack-coverage-fallback`, tasks 3–4): read a row's torrent REAL
 * file list, classify it against the episodes still asked of that hash, and on a coverage failure
 * attempt a fallback swap to the next ranked candidate. If no candidate exists, fail the row with
 * a legible reason. No global blocklist row is ever written — a coverage failure is row-local,
 * this row's fallback only.
 *
 * `not_ready` is never a failure: an empty file list means the torrent is absent or its metadata
 * is still being fetched (the executor is working), so the row stays `published` and nothing is
 * removed. A pack that serves every requested episode is `ok` with zero mutating torrent ops.
 *
 * Classification uses a SINGLE-season target — the season's `activeEpisodesForHash` union — so a
 * shared pack is judged on what is still asked of it AND a row's coverage never depends on another
 * season's files (the multi-season episode-number collision the task 2 review flagged cannot leak
 * through here). The union is the whole active set of the hash for this row's season, so two rows
 * sharing one torrent see the same verdict.
 *
 * Cross-season isolation: before removing a torrent, we check if ANY other active row (any season)
 * still depends on this hash. If so, the torrent is KEPT (entry-only removal skipped) but the
 * coverage failure verdict/reason is still returned so the row can be failed/swapped by the caller.
 *
 * Sibling row tracking: when a torrent is removed for coverage, we track the hash so sibling rows
 * (same hash, different season) that check later get the cached coverage reason instead of
 * `not_ready` / `torrent_missing`.
 */
@Injectable()
export class QueueCoverageService {
  private readonly logger = new Logger(QueueCoverageService.name);
  private readonly removedForCoverage = new Map<string, string>();

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(TRANSMISSION_PORT) private readonly transmission: TransmissionPort,
    @Inject(TorrentSwapService) private readonly swap: TorrentSwapService,
  ) {}

  async checkRow(item: QueueItem): Promise<CoverageOutcome> {
    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') return { status: 'not_ready' };
    const hash = normaliseInfoHash(infoHash);

    console.log(
      `[COVERAGE DEBUG] checkRow called for item ${item.id}, hash ${hash}, season ${item.season}, episodes ${item.episodes}`,
    );

    // If this hash was removed for coverage before, transition the row to failed
    // with the cached reason (the torrent is already gone, no candidate exists).
    const cachedReason = this.removedForCoverage.get(hash);
    if (cachedReason !== undefined) {
      await this.queue.transition(item.id, 'failed', { lastError: cachedReason });
      return { status: 'failed', reason: cachedReason };
    }

    const files = await this.transmission.listFiles(hash);
    console.log(`[COVERAGE DEBUG] listFiles returned ${files.length} files for hash ${hash}`);
    if (files.length === 0) return { status: 'not_ready' };

    const episodes = await activeEpisodesForHash(this.queue, hash, item.season);
    console.log(
      `[COVERAGE DEBUG] activeEpisodesForHash returned: ${JSON.stringify(episodes)} for hash ${hash}, season ${item.season}`,
    );
    const targets: readonly EpisodeFileTarget[] = [{ season: item.season, episodes }];
    console.log(`[COVERAGE DEBUG] targets: ${JSON.stringify(targets)}`);
    console.log(
      `[COVERAGE DEBUG] files count: ${files.length}, first few: ${files
        .slice(0, 3)
        .map((f) => torrentBasename(f.name))
        .join(', ')}`,
    );
    const verdict = classifyCoverage(files, targets);
    console.log(`[COVERAGE DEBUG] classifyCoverage verdict: ${JSON.stringify(verdict)}`);
    const reason = coverageReason(verdict);
    console.log(`[COVERAGE DEBUG] coverageReason: ${reason}`);
    if (reason === null) return { status: 'ok' };

    // Coverage failure: before removing the torrent, check if ANY OTHER active row
    // (different row ID, any season) still depends on this hash. If so, keep the
    // torrent (entry-only removal is skipped) but still return the coverage failure
    // verdict/reason for Task 4.
    const allActiveRows = await activeRowsForHash(this.queue, hash);
    const otherActiveRows = allActiveRows.filter((row) => row.id !== item.id);
    if (otherActiveRows.length > 0) {
      this.logger.warn(
        `download ${item.id} cannot be served by torrent ${hash} (${reason}); ` +
          `torrent retained because ${otherActiveRows.length} other active row(s) still need it`,
      );
      return verdict.missing.length > 0
        ? { status: 'failed', reason }
        : { status: 'ambiguous', reason };
    }

    // No other active rows depend on this hash: attempt fallback swap.
    const swapOptions: CoverageSwapOptions = {
      coverageReason: reason,
      excludeDownloadId: item.id,
      failOnNoCandidate: true,
    };

    const swapResult = await this.swap.swapForCoverage(item, swapOptions);

    if (swapResult !== null) {
      // Swap succeeded: torrent was removed by swap service.
      this.removedForCoverage.set(hash, reason);
      return { status: 'failed', reason };
    }

    // No candidate found: remove the paused torrent entry-only and fail the row.
    await this.transmission.removeTorrent(hash, false);
    this.removedForCoverage.set(hash, reason);
    this.logger.warn(
      `download ${item.id} cannot be served by torrent ${hash} (${reason}); ` +
        `removed the paused entry only, the row ends with coverage failure`,
    );
    return verdict.missing.length > 0
      ? { status: 'failed', reason }
      : { status: 'ambiguous', reason };
  }
}
