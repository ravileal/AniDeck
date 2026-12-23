import { Inject, Injectable, Logger } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anideck-domain';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { activeEpisodesForHash } from './active-episodes.js';
import { classifyCoverage, coverageReason } from './pack-coverage.js';
import type { EpisodeFileTarget } from './transmission.wanted.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';

/**
 * What `checkRow` decided about one row's torrent. `reason` is the legible failure string
 * (`pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`), absent for `ok`/`not_ready`.
 */
export interface CoverageOutcome {
  readonly status: 'ok' | 'not_ready' | 'failed' | 'ambiguous';
  readonly reason?: string;
}

/**
 * The coverage pass (plan `2026-12-22-pack-coverage-fallback`, task 3): read a row's torrent REAL
 * file list, classify it against the episodes still asked of that hash, and on a coverage failure
 * remove ONLY the paused torrent entry-only and answer a legible reason. No global blocklist row
 * is ever written — a coverage failure is row-local, this row's fallback only — and the row's own
 * `failed`/`swapped` transition and the fallback grab are Task 4's, so this service never writes
 * the queue row: it reads it and acts on the download client only.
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
 */
@Injectable()
export class QueueCoverageService {
  private readonly logger = new Logger(QueueCoverageService.name);

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(TRANSMISSION_PORT) private readonly transmission: TransmissionPort,
  ) {}

  async checkRow(item: QueueItem): Promise<CoverageOutcome> {
    const infoHash = item.infoHash?.trim() ?? '';
    if (infoHash === '') return { status: 'not_ready' };
    const hash = normaliseInfoHash(infoHash);

    const files = await this.transmission.listFiles(hash);
    if (files.length === 0) return { status: 'not_ready' };

    const episodes = await activeEpisodesForHash(this.queue, hash, item.season);
    const targets: readonly EpisodeFileTarget[] = [{ season: item.season, episodes }];
    const verdict = classifyCoverage(files, targets);
    const reason = coverageReason(verdict);
    if (reason === null) return { status: 'ok' };

    // Coverage failure: remove ONLY this torrent, entry-only (deleteLocalData false — the paused
    // payload stays as cache). The row is then failed/swapped by Task 4; this service never writes
    // the queue row, and never a global blocklist.
    await this.transmission.removeTorrent(hash, false);
    this.logger.warn(
      `download ${item.id} cannot be served by torrent ${hash} (${reason}); ` +
        `removed the paused entry only, the row ends by the fallback pass`,
    );
    return verdict.missing.length > 0
      ? { status: 'failed', reason }
      : { status: 'ambiguous', reason };
  }
}
