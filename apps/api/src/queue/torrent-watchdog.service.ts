import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { isBadHealth } from './dto/torrent-health.dto.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import { reconcileMissingTorrents } from './queue.reconcile.js';
import { dueRows, describe, isPaused } from './torrent-watchdog.rows.js';
import { NO_HEALTHY_PEERS, TorrentSwapService } from './torrent-swap.service.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TORRENT_HEALTH_PORT } from './torrent-health.port.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';

/** States that mean "a download is on the way": any of them keeps the hub clock awake (T28.5). */
export const IN_FLIGHT_STATES = ['queued', 'published', 'downloading'] as const;

/** The result of one pass, which is also the hub delivery's answer. */
export interface WatchdogTick {
  /** The pass ran to the end. A `false` here is a database/hub fault, never a verdict. */
  ok: boolean;
  /** Another pass was still running, so this delivery did nothing — the hub must not retry. */
  skipped: boolean;
  /** Probeable rows (`queued`/`published`/`downloading` + infohash) at the start; 0 stops the clock. */
  inFlight: number;
  /** Rows actually probed. */
  probed: number;
  /** Rows that left the chain this pass: swapped for a candidate, or failed as exhausted. */
  swaps: number;
}

const EMPTY_TICK: WatchdogTick = { ok: true, skipped: false, inFlight: 0, probed: 0, swaps: 0 };

/** What one row's judgement did, so the pass can count without a second read. */
export type Judgement = 'swap' | 'fail' | 'probed' | 'none';

/** How each judgement lands in the tick counters — the table the pass counts through. */
export const JUDGEMENT_TALLY: Readonly<Record<Judgement, { probed: number; swaps: number }>> = {
  none: { probed: 0, swaps: 0 },
  probed: { probed: 1, swaps: 0 },
  swap: { probed: 1, swaps: 1 },
  fail: { probed: 1, swaps: 1 },
};

/**
 * The torrent watchdog (T28.3), clocked by the hub (T28.5).
 *
 * There is no timer in this process any more: the hub's `torrent-watchdog-tick` activity publishes
 * a tick every 60 s and its `webhook` subscriber calls `tick()`. The activity is paused while the
 * queue has nothing in flight and resumed by the grab (and by the boot, see `reconcile`), so an
 * idle tracker costs the hub one paused activity instead of a webhook every minute forever.
 *
 * One run at a time: a delivery that arrives while a pass is still probing answers `skipped`, so a
 * hub retry cannot double-count strikes. Before judging anything, the pass fails the rows whose
 * torrent the client no longer holds (T-orphan). A run lists the rows in flight, ignores anything
 * younger than `TORRENT_WATCHDOG_MIN_AGE_SECONDS`, and asks the hub for the health of **all**
 * remaining infohashes in one command (T30.1): a pass costs one container however many rows it
 * judges.
 *
 * - `healthy` / `complete` / `stopped` complete → strikes reset to 0;
 * - `no_peers` / `idle` / `missing` / `stopped` incomplete → strikes += 1 (T39: `stopped` is only
 *   good at `percent >= 100`, where the command already answers `complete`);
 * - `null` / a thrown probe → nothing changes, a warning is logged, and it can never cause a swap;
 * - a hash the batch answered nothing about → that row alone keeps its strikes;
 * - a row with `pausedAt` set (T43) is not probed at all: its silence is the user's decision.
 *
 * At the threshold the row is swapped while the chain is under `TORRENT_WATCHDOG_MAX_SWAPS`; past
 * it the row fails with `no_healthy_peers` once. Every row and every run is wrapped: a pass that
 * throws is logged, and — proving nothing about the queue — never pauses the clock. No due row
 * means no `POST /run` at all, so the idle case costs zero hub calls.
 */
@Injectable()
export class TorrentWatchdogService implements OnModuleInit {
  private readonly logger = new Logger(TorrentWatchdogService.name);
  private running = false;
  private lastTick: WatchdogTick = EMPTY_TICK;

  /**
   * The client the orphan reconcile reads (T-orphan). Property injection, so the constructor keeps
   * the five collaborators the pass judges with — the client is read once per pass, never judged.
   */
  @Inject(TRANSMISSION_PORT)
  private transmission!: TransmissionPort;

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(TORRENT_HEALTH_PORT) private readonly health: TorrentHealthPort,
    @Inject(TorrentSwapService) private readonly swaps: TorrentSwapService,
    @Inject(TorrentWatchdogClock) private readonly clock: TorrentWatchdogClock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * The boot reconciles the clock, because a paused activity survives a restart and nothing else
   * would ever resume it: an api that died with a download in flight would come back with a frozen
   * watchdog. Never throws — a hub that is not up yet costs one warning, not the process.
   */
  onModuleInit(): void {
    void this.reconcile();
  }

  /** Puts the hub activity in the state the database justifies: awake with rows, quiet without. */
  async reconcile(): Promise<void> {
    try {
      if (!this.config.torrentWatchdog) {
        this.logger.log('torrent watchdog disabled by TORRENT_WATCHDOG=0');
        await this.clock.sleep();
        return;
      }
      const rows = await this.inFlightRows(new Date());
      if (rows.length > 0) await this.clock.wake();
      else await this.clock.sleep();
      this.logger.log(
        `watchdog clock reconciled: ${rows.length} row(s) in flight, activity ${
          rows.length > 0 ? 'awake' : 'quiet'
        }`,
      );
    } catch (error) {
      this.logger.error(`torrent watchdog reconcile failed: ${describe(error)}`);
    }
  }

  /**
   * One delivery of the hub tick: one pass, a failure that never escapes, and — when the pass proved
   * the queue empty — the pause that stops the next tick. A pass that threw proves nothing about the
   * queue, so it never pauses the activity.
   */
  async tick(): Promise<WatchdogTick> {
    if (this.running) return { ...this.lastTick, skipped: true };

    this.running = true;
    let result: WatchdogTick | null = null;
    try {
      result = await this.runOnce(new Date());
    } catch (error) {
      this.logger.error(`torrent watchdog run failed: ${describe(error)}`);
    } finally {
      this.running = false;
    }

    if (result === null) return { ...this.lastTick, ok: false, skipped: false };
    this.lastTick = result;
    if (result.inFlight === 0) await this.clock.sleep();
    return result;
  }

  /**
   * One pass, exported for the behaviour spec and for a manual run. `now` is injected so the age
   * rule is a pure comparison in tests. Throws only when the database itself fails; a broken row
   * never aborts the rest of the pass.
   */
  async runOnce(now: Date): Promise<WatchdogTick> {
    if (!this.config.torrentWatchdog) return EMPTY_TICK;

    const rows = await this.inFlightRows(now);
    const due = dueRows(rows, now, this.config.torrentWatchdogMinAgeSeconds);
    let probed = 0;
    let swaps = 0;

    if (due.length === 0) {
      return { ok: true, skipped: false, inFlight: rows.length, probed, swaps };
    }

    // One probe for the whole pass: N rows cost one container, not N. A hub problem (null) leaves
    // every strike untouched; a hash the answer skips is that row's failed probe only.
    const hashes = [...new Set(due.map((row) => (row.infoHash ?? '').trim().toLowerCase()))];
    let batch: Awaited<ReturnType<TorrentHealthPort['probe']>> = null;
    try {
      batch = await this.health.probe(hashes);
    } catch (error) {
      this.logger.warn(
        `torrent health probe failed for ${hashes.length} hash(es): ${describe(error)}`,
      );
    }

    if (batch === null) {
      this.logger.warn(
        `torrent health probe answered nothing for ${hashes.length} hash(es); leaving strikes untouched`,
      );
      return { ok: true, skipped: false, inFlight: rows.length, probed, swaps };
    }

    for (const row of due) {
      const health = batch.byHash.get((row.infoHash ?? '').trim().toLowerCase());
      if (health === undefined) {
        this.logger.warn(
          `torrent health probe answered no verdict for ${row.id}; leaving strikes untouched`,
        );
        continue;
      }
      try {
        const tally = JUDGEMENT_TALLY[await this.judge(row, health, now)];
        probed += tally.probed;
        swaps += tally.swaps;
      } catch (error) {
        // One broken row must not swallow the rest of the pass.
        this.logger.error(`torrent watchdog failed on ${row.id}: ${describe(error)}`);
      }
    }

    return { ok: true, skipped: false, inFlight: rows.length, probed, swaps };
  }

  /**
   * Every row that keeps the clock awake: `queued` included (it is still a download on the way),
   * but only with an infohash — a row that will be added by URL can never be probed, so waking the
   * hub for it would be a tick that cannot produce a verdict.
   *
   * A paused row (T43) is left out for the same reason: there is nothing to judge, and counting it
   * would keep a paused download ticking the hub forever. `QueueService.resume` wakes the clock
   * again when the torrent is running.
   *
   * The answer is *what is really in flight*, not what the rows claim: the orphan reconcile runs
   * first (T-orphan), so a row whose torrent left the client is `failed` before it can be counted
   * here — and before any probe could rewrite its reason with a health verdict.
   */
  private async inFlightRows(now: Date): Promise<QueueItem[]> {
    // T-orphan: a row whose torrent left the client is not in flight, whatever its state says.
    // Reconciling before the list is built keeps the pass to one client read and makes the answer
    // honest for its two callers, the tick and the boot.
    await reconcileMissingTorrents(
      { queue: this.queue, transmission: this.transmission, config: this.config },
      now,
    );
    const lists = await Promise.all(IN_FLIGHT_STATES.map((state) => this.queue.list({ state })));
    return lists
      .flat()
      .filter((row) => row.infoHash !== null && row.infoHash.trim() !== '')
      .filter((row) => !isPaused(row));
  }

  /** One verdict and its bookkeeping: persist, reset/accrue strikes, swap or fail at the threshold. */
  private async judge(row: QueueItem, health: TorrentHealth, now: Date): Promise<Judgement> {
    const bad = isBadHealth(health);
    const strikes = bad ? (row.strikes ?? 0) + 1 : 0;
    const updated = await this.queue.updateHealth(row.id, {
      verdict: health.verdict,
      checkedAt: now.toISOString(),
      details: { ...health },
      strikes,
    });
    // The row vanished between the probe and the write: there is nothing to judge or swap.
    if (updated === null) return 'none';
    const current = updated;

    if (!bad || strikes < this.config.torrentWatchdogStrikes) return 'probed';

    const chainId = current.chainId ?? current.id;
    const performed = await this.queue.countSwapsInChain(chainId);
    if (performed >= this.config.torrentWatchdogMaxSwaps) {
      this.logger.warn(
        `chain ${chainId} exhausted ${performed} swap(s); marking ${current.id} failed`,
      );
      await this.queue.transition(current.id, 'failed', { lastError: NO_HEALTHY_PEERS });
      return 'fail';
    }

    await this.swaps.swap(current, health);
    return 'swap';
  }
}
