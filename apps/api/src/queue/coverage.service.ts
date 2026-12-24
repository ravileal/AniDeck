import { Inject, Injectable, Logger } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anideck-domain';
import { QUEUE_REPOSITORY, RELEASE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository, ReleaseRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';
import { activeEpisodesForHash, activeRowsForHash } from './active-episodes.js';
import { classifyCoverage, coverageReason } from './pack-coverage.js';
import type { EpisodeFileTarget } from './transmission.wanted.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TorrentFile, TransmissionPort } from './transmission.port.js';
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
 * Approach 2: coverage comes from the torrent's REAL files, not from a title/season label alone.
 * An explicitly unlabeled whole-series batch (`isUnlabeledBatch(release.parsed)`) with at most one
 * distinct file season label is classified with the single-label guard in `classifyCoverage`, so a
 * season-2 row can be served by S01 whole-series files; explicitly labeled foreign-season releases
 * and mixed-season file lists stay strict.
 *
 * Cross-season isolation: before removing a torrent, we check if ANY other active row (any season)
 * still depends on this hash. If so, the torrent is KEPT (entry-only removal skipped) but the
 * coverage failure verdict/reason is still returned so the row can be failed/swapped by the caller.
 *
 * Removed-torrent snapshot: when a torrent is removed for coverage, its real file list is kept by
 * hash. Later sibling rows are classified against what THAT row still asks of the snapshot — never
 * a single cached reason for every row — so a present episode is never failed with another row's
 * missing episode. A row whose own episodes were covered stays `not_ready` (the torrent is gone).
 */
@Injectable()
export class QueueCoverageService {
  private readonly logger = new Logger(QueueCoverageService.name);
  /** Real file list of a torrent removed by coverage, so sibling rows classify per-row. */
  private readonly removedForCoverage = new Map<string, readonly TorrentFile[]>();

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(TRANSMISSION_PORT) private readonly transmission: TransmissionPort,
    @Inject(TorrentSwapService) private readonly swap: TorrentSwapService,
  ) {}

  async checkRow(item: QueueItem): Promise<CoverageOutcome> {
    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') return { status: 'not_ready' };
    const hash = normaliseInfoHash(infoHash);
    const release = item.releaseId === null ? null : await this.releases.findById(item.releaseId);
    const unlabeledBatch = release !== null && isUnlabeledBatch(release.parsed);

    const files = await this.transmission.listFiles(hash);
    if (files.length === 0) {
      // The torrent is gone: use the removed snapshot to judge THIS row's own active union,
      // never a single cached reason from whichever row caused the removal.
      const removedFiles = this.removedForCoverage.get(hash);
      if (removedFiles === undefined) return { status: 'not_ready' };
      const removedEpisodes = await activeEpisodesForHash(this.queue, hash, item.season);
      const removedTargets: readonly EpisodeFileTarget[] = [
        { season: item.season, episodes: removedEpisodes },
      ];
      const removedVerdict = classifyCoverage(removedFiles, removedTargets, { unlabeledBatch });
      const removedReason = coverageReason(removedVerdict);
      if (removedReason === null) return { status: 'not_ready' };
      await this.queue.transition(item.id, 'failed', { lastError: removedReason });
      return removedVerdict.missing.length > 0
        ? { status: 'failed', reason: removedReason }
        : { status: 'ambiguous', reason: removedReason };
    }
    // A live file list supersedes any removed snapshot for this hash (e.g. a fresh re-add).
    this.removedForCoverage.delete(hash);

    const episodes = await activeEpisodesForHash(this.queue, hash, item.season);
    const targets: readonly EpisodeFileTarget[] = [{ season: item.season, episodes }];
    const verdict = classifyCoverage(files, targets, { unlabeledBatch });
    const reason = coverageReason(verdict);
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
      this.removedForCoverage.set(hash, files);
      return verdict.missing.length > 0
        ? { status: 'failed', reason }
        : { status: 'ambiguous', reason };
    }

    // No candidate found: remove the paused torrent entry-only and fail the row.
    await this.transmission.removeTorrent(hash, false);
    this.removedForCoverage.set(hash, files);
    this.logger.warn(
      `download ${item.id} cannot be served by torrent ${hash} (${reason}); ` +
        `removed the paused entry only, the row ends with coverage failure`,
    );
    return verdict.missing.length > 0
      ? { status: 'failed', reason }
      : { status: 'ambiguous', reason };
  }
}
