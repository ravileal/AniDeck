/**
 * Lost `download.completed` recovery (spec 21).
 *
 * A hook delivery can die forever while the hub watchdog is paused; the torrent is already finished
 * in the client, but nothing ever calls the domain completion. The queue read is the other place the
 * user looks at that row, so it asks this one service to probe the live hashes and finish any row
 * that is already done. It is not a second watchdog: no strikes, no swaps, no clock, no hub event —
 * only `QueueEventService.complete()`, the same domain work the watchdog calls.
 */
import { IMPORT_ELIGIBLE_STATES } from '@ravileal/anime-tracker-domain';
import type { AppConfig } from '../config/config.js';
import type { QueueItem } from '../db/types.js';
import { isBadHealth } from './dto/torrent-health.dto.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import { QueueEventService } from './queue.events.js';
import { isPaused } from './torrent-watchdog.rows.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import type { TransmissionPort } from './transmission.port.js';

/** One probe per hash per minute, on reads, on top of the hub's own watchdog cadence. */
export const COMPLETION_PROBE_INTERVAL_MS = 60_000;

/**
 * The one "this torrent is finished" rule, shared with the watchdog. `stopped` at 100% is finished;
 * a paused or incomplete torrent never is. If this changes, both callers change together.
 */
export const isFinished = (item: QueueItem, health: TorrentHealth): boolean =>
  health.found &&
  (health.verdict === 'complete' || (health.verdict === 'stopped' && !isBadHealth(health))) &&
  IMPORT_ELIGIBLE_STATES.includes(item.state);

export interface RecoveryDeps {
  readonly health: TorrentHealthPort;
  readonly transmission: TransmissionPort;
  readonly events: QueueEventService;
  readonly config: AppConfig;
  /** Injected so the throttle can be measured without a real clock or a host timer. */
  readonly now?: () => Date;
}

const normalise = (value: string | null): string => (value ?? '').trim().toLowerCase();

const eligibleRows = (rows: readonly QueueItem[]): QueueItem[] =>
  rows.filter(
    (row) =>
      IMPORT_ELIGIBLE_STATES.includes(row.state) &&
      row.infoHash !== null &&
      row.infoHash.trim() !== '' &&
      !isPaused(row),
  );

export class QueueCompletionRecoveryService {
  private readonly lastProbe = new Map<string, number>();

  constructor(private readonly deps: RecoveryDeps) {}

  /** One pass over the live rows; a failed probe stamps the throttle and changes nothing else. */
  async recover(rows: readonly QueueItem[]): Promise<void> {
    const eligible = eligibleRows(rows);
    const hashes = [...new Set(eligible.map((row) => normalise(row.infoHash)))];
    const due = this.dueHashes(hashes);
    if (due.length === 0) return;

    const batch = await this.deps.health.probe(due);
    if (batch === null) return;
    for (const row of eligible) await this.completeIfFinished(row, batch.byHash);
  }

  private dueHashes(hashes: readonly string[]): string[] {
    const now = (this.deps.now ?? (() => new Date()))().getTime();
    const due = hashes.filter(
      (hash) =>
        now - (this.lastProbe.get(hash) ?? Number.NEGATIVE_INFINITY) >=
        COMPLETION_PROBE_INTERVAL_MS,
    );
    for (const hash of due) this.lastProbe.set(hash, now);
    return due;
  }

  private async completeIfFinished(
    row: QueueItem,
    byHash: ReadonlyMap<string, TorrentHealth>,
  ): Promise<void> {
    const health = byHash.get(normalise(row.infoHash));
    if (health === undefined || !isFinished(row, health)) return;

    const hash = (row.infoHash ?? '').trim();
    const name = (await this.deps.transmission.listFiles(hash))[0]?.name.split('/')[0];
    await this.deps.events.complete({
      download_id: row.id,
      hash,
      name,
      dir: this.deps.config.downloadsPath,
    });
  }
}
