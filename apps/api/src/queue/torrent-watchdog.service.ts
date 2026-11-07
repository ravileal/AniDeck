import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { isBadTorrentHealthVerdict } from './dto/torrent-health.dto.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import { NO_HEALTHY_PEERS, TorrentSwapService } from './torrent-swap.service.js';
import { TORRENT_HEALTH_PORT } from './torrent-health.port.js';
import type { TorrentHealthPort } from './torrent-health.port.js';

/** The two states a torrent can be judged in; `queued` has not reached the client yet. */
export const WATCHDOG_STATES = ['published', 'downloading'] as const;

/**
 * The torrent watchdog (T28.3).
 *
 * One interval, one run at a time. A run lists the rows in flight, ignores anything younger than
 * `TORRENT_WATCHDOG_MIN_AGE_SECONDS` (a torrent needs time to find peers) and asks the hub for the
 * peer health of each remaining infohash. The answer updates the row snapshot and the strike count:
 *
 * - `healthy` / `complete` / `stopped` → strikes reset to 0;
 * - `no_peers` / `idle` / `missing` → strikes += 1;
 * - `null` / a thrown probe (hub down, unusable answer) → nothing changes, a warning is logged and
 *   the probe can never cause a swap.
 *
 * At the threshold the row is swapped while the chain is under `TORRENT_WATCHDOG_MAX_SWAPS`; past
 * it the row fails with `no_healthy_peers` once and leaves the two probed states. Every row and
 * every run is wrapped: an interval that throws would kill the feature silently, which is the one
 * failure mode this design cannot afford.
 *
 * The idle case costs zero hub calls: no due row means no `POST /run` at all, and the sandbox may
 * have no downloads for hours.
 */
@Injectable()
export class TorrentWatchdogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TorrentWatchdogService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(TORRENT_HEALTH_PORT) private readonly health: TorrentHealthPort,
    @Inject(TorrentSwapService) private readonly swaps: TorrentSwapService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    if (!this.config.torrentWatchdog) {
      this.logger.log('torrent watchdog disabled by TORRENT_WATCHDOG=0');
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.torrentWatchdogIntervalMs);
    // `unref` so the probe cadence never keeps the process alive on its own.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** The interval entry point: one run at a time, and a failure never escapes. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce(new Date());
    } catch (error) {
      this.logger.error(`torrent watchdog run failed: ${describe(error)}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * One pass, exported for the behaviour spec and for a manual run. `now` is injected so the age
   * rule is a pure comparison in tests.
   */
  async runOnce(now: Date): Promise<void> {
    if (!this.config.torrentWatchdog) return;

    const rows = await this.dueRows(now);
    for (const row of rows) {
      try {
        await this.judge(row, now);
      } catch (error) {
        // One broken row must not swallow the rest of the pass.
        this.logger.error(`torrent watchdog failed on ${row.id}: ${describe(error)}`);
      }
    }
  }

  /** Rows in `published`/`downloading`, with an infohash, old enough to be judged. */
  private async dueRows(now: Date): Promise<QueueItem[]> {
    const [published, downloading] = await Promise.all([
      this.queue.list({ state: 'published' }),
      this.queue.list({ state: 'downloading' }),
    ]);
    const minAgeMs = this.config.torrentWatchdogMinAgeSeconds * 1_000;
    const nowMs = now.getTime();

    return [...published, ...downloading].filter((row) => {
      if (row.infoHash === null || row.infoHash.trim() === '') return false;
      const createdAt = Date.parse(row.createdAt);
      if (!Number.isFinite(createdAt)) return false;
      return nowMs - createdAt >= minAgeMs;
    });
  }

  /** One probe and its bookkeeping: persist, reset/accrue strikes, swap or fail at the threshold. */
  private async judge(row: QueueItem, now: Date): Promise<void> {
    const infoHash = row.infoHash ?? '';
    let health: TorrentHealth | null;
    try {
      health = await this.health.probe({ infoHash, downloadId: row.id });
    } catch (error) {
      this.logger.warn(`torrent health probe failed for ${row.id}: ${describe(error)}`);
      return;
    }

    if (health === null) {
      this.logger.warn(
        `torrent health probe answered nothing for ${row.id}; leaving strikes untouched`,
      );
      return;
    }

    const bad = isBadTorrentHealthVerdict(health.verdict);
    const strikes = bad ? (row.strikes ?? 0) + 1 : 0;
    const updated = await this.queue.updateHealth(row.id, {
      verdict: health.verdict,
      checkedAt: now.toISOString(),
      details: { ...health },
      strikes,
    });
    // The row vanished between the probe and the write: there is nothing to judge or swap.
    if (updated === null) return;
    const current = updated;

    if (!bad || strikes < this.config.torrentWatchdogStrikes) return;

    const chainId = current.chainId ?? current.id;
    const performed = await this.queue.countSwapsInChain(chainId);
    if (performed >= this.config.torrentWatchdogMaxSwaps) {
      this.logger.warn(
        `chain ${chainId} exhausted ${performed} swap(s); marking ${current.id} failed`,
      );
      await this.queue.transition(current.id, 'failed', { lastError: NO_HEALTHY_PEERS });
      return;
    }

    await this.swaps.swap(current, health);
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
