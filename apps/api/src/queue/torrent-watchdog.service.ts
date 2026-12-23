import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { OUTBOX_REPOSITORY, QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { OutboxRepository, QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { isBadHealth } from './dto/torrent-health.dto.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import { isFinished } from './queue.completion-recovery.js';
import { QueueCoverageService } from './coverage.service.js';
import { QueueEventService } from './queue.events.js';
import { reconcileMissingTorrents } from './queue.reconcile.js';
import { recomputeWantedAfterTerminal } from './active-episodes.js';
import { dueRows, describe, isPaused, isStalledDownload } from './torrent-watchdog.rows.js';
import { NO_HEALTHY_PEERS, TorrentSwapService } from './torrent-swap.service.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TORRENT_HEALTH_PORT } from './torrent-health.port.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';
import { parseTorrentHealthSnapshot } from './dto/torrent-health.dto.js';

/** States that mean "a download is on the way": any of them keeps the hub clock awake (T28.5). */
export const IN_FLIGHT_STATES = ['queued', 'published', 'downloading'] as const;

/** One pass, which is also the hub delivery's answer. */
export interface WatchdogTick {
  ok: boolean; // ran to the end; false is a database/hub fault, never a verdict
  skipped: boolean; // a pass was already running; the hub must not retry
  inFlight: number; // probeable rows at the start; 0 stops the clock
  probed: number; // rows judged this pass
  swaps: number; // rows swapped or failed as exhausted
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

const nextStrikes = (bad: boolean, row: QueueItem): number => (bad ? (row.strikes ?? 0) + 1 : 0);

/** Minimum percent to consider a torrent "almost done" and exempt from stall fallback. */
const ALMOST_DONE_PERCENT = 90;

/** Fallback reason prefix for stall-based swaps. */
export const TORRENT_STALLED = 'torrent_stalled';

/**
 * The torrent watchdog (T28.3), clocked by the hub (T28.5): one delivery, one pass, no timer here.
 * It sleeps when nothing is in flight and wakes on a grab or boot. At most one pass runs at a time;
 * rows whose torrent left the client fail before any judgement (T-orphan). One batch probes all due
 * hashes (T30.1).
 *
 * Strategy:
 * - Coverage failure (missing/ambiguous episode) → immediate fallback via QueueCoverageService
 * - Healthy torrent with progress (rateDownload > 0) → reset strikes, update healthDetails
 * - Healthy torrent at >= 90% → reset strikes, update healthDetails
 * - Healthy torrent < 90% with no progress for TORRENT_WATCHDOG_STALL_SECONDS → fallback swap
 * - Bad verdict (no_peers, idle, missing, stopped<100%) → accrue strikes, swap at threshold
 */
@Injectable()
export class TorrentWatchdogService implements OnModuleInit {
  private readonly logger = new Logger(TorrentWatchdogService.name);
  private running = false;
  private lastTick: WatchdogTick = EMPTY_TICK;

  /** The client the orphan reconcile reads (T-orphan); read once per pass, never judged. */
  @Inject(TRANSMISSION_PORT)
  private transmission!: TransmissionPort;

  /** Completion is domain work, never a republished hub event; property-injected like the client. */
  @Inject(QueueEventService)
  private events!: QueueEventService;

  /**
   * The spec-53 wanted recompute the watchdog fires after its own terminals (`failed` when the
   * chain is exhausted, `swapped` once the swap service answered). Optional like the other
   * property injections: a stack without a publisher warns-and-skips instead of failing the pass.
   */
  @Optional()
  @Inject(EVENT_PUBLISHER)
  private publisher?: EventPublisherPort;

  /** Spec 59: reconcile leaves rows with a pending `download.queued` outbox alone. */
  @Optional()
  @Inject(OUTBOX_REPOSITORY)
  private outbox?: OutboxRepository;

  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(TORRENT_HEALTH_PORT) private readonly health: TorrentHealthPort,
    @Inject(TorrentSwapService) private readonly swaps: TorrentSwapService,
    @Inject(TorrentWatchdogClock) private readonly clock: TorrentWatchdogClock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(QueueCoverageService) private readonly coverage: QueueCoverageService,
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
      console.log(`[WATCHDOG DEBUG] No due rows for this tick`);
      return { ok: true, skipped: false, inFlight: rows.length, probed, swaps };
    }

    console.log(
      `[WATCHDOG DEBUG] Due rows: ${due.length} - ${due.map((r) => `${r.id} (${r.infoHash})`).join(', ')}`,
    );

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
      // PC-5: Coverage check runs BEFORE health probe. A coverage failure preempts health.
      console.log(
        `[WATCHDOG DEBUG] Calling coverage.checkRow for row ${row.id}, hash ${row.infoHash}, season ${row.season}, episodes ${row.episodes}`,
      );
      const coverageOutcome = await this.coverage.checkRow(row);
      console.log(
        `[WATCHDOG DEBUG] coverageOutcome for row ${row.id}: ${JSON.stringify(coverageOutcome)}`,
      );

      if (coverageOutcome.status === 'not_ready') {
        // Torrent/metadata not ready yet — skip health probe, leave row alone.
        continue;
      }

      if (coverageOutcome.status === 'failed' || coverageOutcome.status === 'ambiguous') {
        // Coverage failure already handled by QueueCoverageService (swap or fail with legible reason).
        // Count as a swap/fail in the tick tally.
        swaps += 1;
        probed += 1;
        continue;
      }

      // coverageOutcome.status === 'ok' — proceed with health probe.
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
    console.log(`[WATCHDOG DEBUG] inFlightRows called`);
    // T-orphan: a row whose torrent left the client is not in flight, whatever its state says.
    // Reconciling before the list is built keeps the pass to one client read and makes the answer
    // honest for its two callers, the tick and the boot.
    await reconcileMissingTorrents(
      {
        queue: this.queue,
        transmission: this.transmission,
        config: this.config,
        outbox: this.outbox ?? null,
      },
      now,
    );
    const lists = await Promise.all(IN_FLIGHT_STATES.map((state) => this.queue.list({ state })));
    const rows = lists
      .flat()
      .filter((row) => row.infoHash !== null && row.infoHash.trim() !== '')
      .filter((row) => !isPaused(row));
    console.log(
      `[WATCHDOG DEBUG] inFlightRows returning ${rows.length} rows: ${rows.map((r) => `${r.id} state=${r.state} hash=${r.infoHash}`).join(', ')}`,
    );
    return rows;
  }

  /** One verdict and its bookkeeping: persist, reset/accrue strikes, swap or fail at the threshold. */
  private async judge(row: QueueItem, health: TorrentHealth, now: Date): Promise<Judgement> {
    // S56: a download the probe calls healthy but has not seen move (rate 0, idle past the
    // stall threshold) accrues strikes like a bad verdict.
    const bad = isBadHealth(health) || isStalledDownload(health);

    // Read previous health snapshot for progress comparison.
    const prevHealth =
      row.healthDetails !== null && row.healthDetails !== undefined
        ? parseTorrentHealthSnapshot(row.healthDetails)
        : null;

    // Progress tracking logic:
    // - If percent >= 90%: almost done, reset strikes, update healthDetails
    // - If rateDownload > 0: progress made, reset strikes, update healthDetails
    // - If healthy (not bad) but no progress: check stall threshold
    // - If bad verdict: accrue strikes as before

    let strikes = nextStrikes(bad, row);
    let judgement: Judgement = 'probed';

    // Finished torrent (100%): domain work, no hub event.
    if (isFinished(row, health)) {
      const hash = (row.infoHash ?? '').trim();
      const name = (await this.transmission.listFiles(hash))[0]?.name.split('/')[0];
      const dir = this.config.downloadsPath;
      // Update health with zero strikes for finished torrent BEFORE complete,
      // so the snapshot reflects the final state.
      strikes = 0;
      const updated = await this.queue.updateHealth(row.id, {
        verdict: health.verdict,
        checkedAt: now.toISOString(),
        details: { ...health },
        strikes,
      });
      if (updated !== null) {
        await this.events.complete({ download_id: updated.id, hash, name, dir });
      }
      return 'probed';
    }

    // published -> downloading transition when probe witnesses progress.
    // Use the current row reference (may have been updated by updateHealth above).
    if (row.state === 'published' && (health.percent > 0 || health.rateDownload > 0)) {
      await this.queue.transition(row.id, 'downloading', {});
    }

    // Progress tracking for healthy torrents.
    if (!bad) {
      const hasProgress = health.rateDownload > 0;
      const almostDone = health.percent >= ALMOST_DONE_PERCENT;

      if (hasProgress || almostDone) {
        // Progress or almost done: reset strikes, update health snapshot.
        strikes = 0;
        judgement = 'probed';
      } else {
        // Healthy but no progress: check stall threshold.
        const stallSeconds = this.config.torrentWatchdogStallSeconds;
        if (stallSeconds > 0 && prevHealth !== null) {
          const prevCheckedAt = new Date(row.healthCheckedAt ?? 0).getTime();
          const nowMs = now.getTime();
          const idleMs = nowMs - prevCheckedAt;
          const prevRate = prevHealth.rateDownload ?? 0;

          // Stall if no progress since last check and we've exceeded the stall window.
          if (prevRate === 0 && health.rateDownload === 0 && idleMs >= stallSeconds * 1000) {
            this.logger.warn(
              `download ${row.id} stalled at ${health.percent}% for ${Math.round(idleMs / 1000)}s ` +
                `(stall threshold: ${stallSeconds}s); triggering fallback swap`,
            );
            const stallReason = `${TORRENT_STALLED}:${Math.round(health.percent)}%_${stallSeconds}s`;
            const swapped = await this.swaps.swapForStall(row, {
              stallReason,
              excludeDownloadId: row.id,
              failOnNoCandidate: true,
            });
            if (swapped !== null) {
              judgement = 'swap';
            } else {
              // No candidate: fail the row with stall reason.
              await this.queue.transition(row.id, 'failed', { lastError: stallReason });
              await this.recomputeWanted(row);
              judgement = 'fail';
            }
          }
        }
      }
    }

    // Update health snapshot (always, so we have a baseline for next run).
    const updated = await this.queue.updateHealth(row.id, {
      verdict: health.verdict,
      checkedAt: now.toISOString(),
      details: { ...health },
      strikes,
    });

    // The row vanished between the probe and the write: there is nothing to judge or swap.
    if (updated === null) return 'none';

    // Use the updated row for subsequent operations (the mock replaces the object reference).
    const current = updated;

    // Bad verdict path: accrue strikes, swap at threshold.
    if (bad && judgement === 'probed') {
      if (strikes < this.config.torrentWatchdogStrikes) return 'probed';

      // S56 teto: cap is the ONLY health failure — chain exhausted at threshold has nowhere healthy left to go.
      const chainId = current.chainId ?? current.id;
      const performed = await this.queue.countSwapsInChain(chainId);
      if (performed >= this.config.torrentWatchdogMaxSwaps) {
        this.logger.warn(
          `chain ${chainId} exhausted ${performed} swap(s); marking ${current.id} failed`,
        );
        await this.queue.transition(current.id, 'failed', { lastError: NO_HEALTHY_PEERS });
        await this.recomputeWanted(current);
        return 'fail';
      }

      const swapped = await this.swaps.swap(current, health);
      if (swapped === null) return this.keepProbing(row, health, now);
      await this.recomputeWanted(row);
      return 'swap';
    }

    return judgement;
  }

  /**
   * Spec 53: the row just turned terminal under the watchdog (`failed`/`swapped` above), so the
   * torrent's wanted set is recomputed from the rows still active on its hash. The import
   * terminals the watchdog merely triggers through `complete()` recompute inside
   * `QueueEventService` instead — this hook never duplicates that publish. Never throws.
   */
  private async recomputeWanted(row: QueueItem): Promise<void> {
    await recomputeWantedAfterTerminal(
      {
        queue: this.queue,
        publisher: this.publisher ?? null,
        transmission: this.transmission ?? null,
        warn: (message) => this.logger.warn(message),
      },
      row,
    );
  }

  /**
   * No usable/healthier candidate (S56): keep this torrent and keep probing it next cycle. The
   * strike cycle restarts so the candidate search re-runs only after another full threshold of
   * bad verdicts instead of on every tick.
   */
  private async keepProbing(
    current: QueueItem,
    health: TorrentHealth,
    now: Date,
  ): Promise<Judgement> {
    await this.queue.updateHealth(current.id, {
      verdict: health.verdict,
      checkedAt: now.toISOString(),
      details: { ...health },
      strikes: 0,
    });
    return 'probed';
  }
}
