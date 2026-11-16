import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { isBadHealth } from './dto/torrent-health.dto.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import { NO_HEALTHY_PEERS, TorrentSwapService } from './torrent-swap.service.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TORRENT_HEALTH_PORT } from './torrent-health.port.js';
import type { TorrentHealthPort } from './torrent-health.port.js';

/** The two states a torrent can be judged in; `queued` has not reached the client yet. */
export const WATCHDOG_STATES = ['published', 'downloading'] as const;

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
type Judgement = 'swap' | 'fail' | 'probed' | 'none';

/**
 * The torrent watchdog (T28.3), clocked by the hub (T28.5).
 *
 * There is no timer in this process any more: the hub's `torrent-watchdog-tick` activity publishes
 * a tick every 60 s, its `webhook` subscriber delivers it to the api, and the delivery handler calls
 * `tick()`. The activity is paused while the queue has nothing in flight and resumed by the grab
 * (and by the boot, see `reconcile`) — the cadence is a line in the topology file, like every other
 * clock of the stack, and an idle tracker costs the hub one paused activity instead of a webhook
 * every minute forever.
 *
 * One run at a time: a delivery that arrives while a pass is still probing answers `skipped`, so a
 * hub retry cannot double-count strikes. A run lists the rows in flight, ignores anything younger
 * than `TORRENT_WATCHDOG_MIN_AGE_SECONDS` (a torrent needs time to find peers) and asks the hub for
 * the peer health of **all** remaining infohashes in one command: the probe is batched (T30.1), so a
 * pass costs one disposable container no matter how many rows it judges.
 *
 * - `healthy` / `complete` / `stopped` complete → strikes reset to 0;
 * - `no_peers` / `idle` / `missing` / `stopped` incomplete → strikes += 1. A paused and incomplete
 *   torrent downloads nothing, so it is never health (T39); `stopped` only counts as good at
 *   `percent >= 100`, when the command already answers `complete`;
 * - `null` / a thrown probe (hub down, unusable answer) → nothing changes, a warning is logged and
 *   the probe can never cause a swap;
 * - a hash the batch answered nothing about → that row alone keeps its strikes;
 * - a row with `pausedAt` set (T43) is not probed at all: the user stopped that torrent, so its
 *   silence is a decision, and the row never keeps the hub clock awake either.
 *
 * At the threshold the row is swapped while the chain is under `TORRENT_WATCHDOG_MAX_SWAPS`; past it
 * the row fails with `no_healthy_peers` once and leaves the two probed states. Every row and every
 * run is wrapped: a pass that throws is logged, and — because a thrown pass proves nothing about the
 * queue — it never pauses the clock.
 *
 * The idle case costs zero hub calls: no due row means no `POST /run` at all, and the sandbox may
 * have no downloads for hours.
 */
@Injectable()
export class TorrentWatchdogService implements OnModuleInit {
  private readonly logger = new Logger(TorrentWatchdogService.name);
  private running = false;
  private lastTick: WatchdogTick = EMPTY_TICK;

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
      const rows = await this.inFlightRows();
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

    const rows = await this.inFlightRows();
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
        const outcome = await this.judge(row, health, now);
        if (outcome !== 'none') probed += 1;
        if (outcome === 'swap' || outcome === 'fail') swaps += 1;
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
   */
  private async inFlightRows(): Promise<QueueItem[]> {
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

/**
 * A torrent the user paused (T43) is never judged: it is stopped on purpose, so its "no peers" is
 * the user's decision and not a dead swarm. Without this the pause would become a swap — or a
 * `failed` row — within `strikes × 60 s`.
 */
const isPaused = (row: Pick<QueueItem, 'pausedAt'>): boolean =>
  row.pausedAt !== null && row.pausedAt !== undefined;

/**
 * The rows worth a probe: in the two judged states, with an infohash, not paused by the user, and
 * old enough that its absence of peers is a fact rather than an early verdict.
 */
const dueRows = (rows: readonly QueueItem[], now: Date, minAgeSeconds: number): QueueItem[] => {
  const minAgeMs = minAgeSeconds * 1_000;
  const nowMs = now.getTime();

  return rows.filter((row) => {
    if (!(WATCHDOG_STATES as readonly string[]).includes(row.state)) return false;
    if (row.infoHash === null || row.infoHash.trim() === '') return false;
    if (isPaused(row)) return false;
    const createdAt = Date.parse(row.createdAt);
    if (!Number.isFinite(createdAt)) return false;
    return nowMs - createdAt >= minAgeMs;
  });
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
