import { Inject, Injectable, Logger } from '@nestjs/common';
import { createSseParser } from '../common/sse.js';
import type { SseFrame } from '../common/sse.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { toDownloadProgressDto } from './dto/download-progress.dto.js';
import type { DownloadProgressDto } from './dto/download-progress.dto.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { QueueChangeNotifier } from './queue.change.notifier.js';
import { QueueService } from './queue.service.js';

/**
 * The one live feed of `/queue` (tasks T24.1 and T29.1).
 *
 * Two sources, one subscription per viewer:
 *
 * - **rows** — the queue itself. The screen no longer polls `GET /api/v1/queue`, so a state change
 *   has to arrive as a frame. The signal comes from `QueueRepository.onMutation` (through
 *   `QueueChangeNotifier`), the service rebuilds the same list the REST route answers, remembers it
 *   with a monotonic `revision` and broadcasts it. Notifications are coalesced over
 *   `QUEUE_STREAM_SNAPSHOT_DEBOUNCE_MS`, because one user action can write several rows (a swap
 *   writes a transition, a swap row and adopts the next download) and the browser needs one frame,
 *   not four. Nothing is rebuilt while nobody is watching: the flag stays dirty and the next viewer
 *   gets a fresh list on connect.
 * - **numbers** — the hub's live `download.progress` samples. The hub is not reachable from a
 *   browser (it lives on the stack network) and its stream has no replay and no retry, so the api
 *   holds exactly one upstream `GET /stream?topic=download.progress` for every viewer, remembers the
 *   last sample and re-emits it from the controller: N tabs cost one hub connection, and a late tab
 *   still gets a picture at once.
 *
 * The first viewer opens the fetch; the last unsubscribe aborts it, cancels the reader, cancels the
 * pending snapshot timer and marks the rows dirty, so no timer or socket survives an empty viewer
 * set (there is no shutdown hook to get wrong). A transport error, a non-2xx answer or an unexpected
 * close is reported as `hub reconnecting` and retried with the declared backoff while anyone is
 * still watching; the loop never throws out.
 */

export const QUEUE_STREAM_TOPIC = 'download.progress';
export const QUEUE_STREAM_BACKOFF_MS = [1000, 2000, 5000] as const;

/**
 * How long a change waits for its neighbours before the list is rebuilt and sent. Short enough to
 * feel immediate, long enough to collapse the writes of one action into a single frame.
 */
export const QUEUE_STREAM_SNAPSHOT_DEBOUNCE_MS = 100;

export interface ProgressEnvelopeDto {
  topic: string;
  seq: number;
  receivedAt: string;
  payload: DownloadProgressDto;
}

/**
 * The queue as the browser paints it: the same rows the REST route answers, plus the bookkeeping
 * that makes a late frame harmless. `revision` grows by one per build, so a client can drop a frame
 * that lost the race with the one it already applied; `generatedAt` is when the read happened, not
 * when a row changed.
 */
export interface QueueSnapshotDto {
  revision: number;
  generatedAt: string;
  count: number;
  items: QueueItemDto[];
}

export type QueueStreamFrame =
  | { event: 'queue'; snapshot: QueueSnapshotDto }
  | { event: 'progress'; envelope: ProgressEnvelopeDto }
  | { event: 'lag'; skipped: number }
  | { event: 'hub'; state: 'live' | 'reconnecting' | 'down'; attempts: number };

type Sink = (frame: QueueStreamFrame) => void;
type HubState = 'live' | 'reconnecting' | 'down';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Resolves after `ms`, or immediately once `signal` aborts; the timer is always cleared. */
const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

/** Backoff for the n-th consecutive failed attempt (1-based), clamped to the last entry. */
const backoffFor = (attempt: number): number =>
  QUEUE_STREAM_BACKOFF_MS[Math.min(attempt - 1, QUEUE_STREAM_BACKOFF_MS.length - 1)] ??
  QUEUE_STREAM_BACKOFF_MS[0];

const parseEnvelope = (data: string): ProgressEnvelopeDto | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const { topic, seq, payload, received_em: receivedAt } = parsed;
  if (typeof topic !== 'string') return null;
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return null;

  const dto = toDownloadProgressDto(payload);
  if (dto === null) return null;

  return {
    topic,
    seq,
    receivedAt: typeof receivedAt === 'string' ? receivedAt : '',
    payload: dto,
  };
};

const parseSkipped = (data: string): number | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { skipped } = parsed;
  return typeof skipped === 'number' && Number.isFinite(skipped) ? skipped : null;
};

@Injectable()
export class QueueStreamService {
  private readonly logger = new Logger(QueueStreamService.name);
  private readonly hubUrl: string;
  private readonly sinks = new Set<Sink>();
  private snapshot: ProgressEnvelopeDto | null = null;
  private controller: AbortController | null = null;
  private running: Promise<void> | null = null;
  private state: 'idle' | HubState = 'idle';
  private failures = 0;

  /** Last list the row stream built, with the revision the browser uses to order frames. */
  private queueSnapshot: QueueSnapshotDto | null = null;
  private queueRevision = 0;
  private queueDirty = true;
  private queueTimer: ReturnType<typeof setTimeout> | null = null;
  private queueInFlight: Promise<QueueSnapshotDto | null> | null = null;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(QueueService) private readonly items: QueueService,
    @Inject(QueueChangeNotifier) private readonly changes: QueueChangeNotifier,
  ) {
    this.hubUrl = config.hubUrl.replace(/\/+$/, '');
    this.changes.onChange(() => this.onQueueMutation());
  }

  subscribe(sink: Sink): () => void {
    this.sinks.add(sink);
    // A viewer that joins while the upstream is already connected missed the transition that said
    // so, and would sit on `connecting` while samples arrived. The state is replayed to the new
    // sink only — the same rule the controller follows for the last sample (T24.1).
    if (this.state !== 'idle') {
      const attempts = this.state === 'live' ? 0 : this.failures;
      try {
        sink({ event: 'hub', state: this.state, attempts });
      } catch {
        // A sink that throws on its first frame is dropped by the caller's own write path.
      }
    }
    this.ensureRunning();

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.sinks.delete(sink);
      if (this.sinks.size === 0) this.stop();
    };
  }

  lastSnapshot(): ProgressEnvelopeDto | null {
    return this.snapshot;
  }

  /**
   * The list a connecting client paints with.
   *
   * A connect is also the user's "Atualizar" (the page reopens the stream instead of polling), so it
   * always reads: the cache only spares the second viewer of the same second, through
   * `queueInFlight`. Never broadcasts — the caller writes the frame to its own client, and every
   * other viewer already has a list (or gets one when it subscribes).
   */
  currentQueue(): Promise<QueueSnapshotDto | null> {
    this.queueDirty = true;
    return this.buildQueue();
  }

  private ensureRunning(): void {
    if (this.running !== null) return;

    const controller = new AbortController();
    this.controller = controller;
    this.running = this.run(controller.signal).finally(() => {
      this.running = null;
      this.controller = null;
      // A viewer may have arrived while the aborted loop was unwinding; it deserves its own fetch.
      if (this.sinks.size > 0) this.ensureRunning();
    });
  }

  private stop(): void {
    this.failures = 0;
    this.state = 'idle';
    this.controller?.abort();
    if (this.queueTimer !== null) {
      clearTimeout(this.queueTimer);
      this.queueTimer = null;
    }
    // Nobody is watching, so nothing is rebuilt now. The flag is what makes the next viewer's
    // snapshot fresh instead of a list frozen at the moment the last tab closed.
    this.queueDirty = true;
  }

  /**
   * A row changed. Without viewers the only thing worth doing is remembering that the cache is
   * stale; with viewers the rebuild waits `QUEUE_STREAM_SNAPSHOT_DEBOUNCE_MS` so the writes of one
   * action become one frame.
   */
  private onQueueMutation(): void {
    this.queueDirty = true;
    if (this.sinks.size === 0) return;

    if (this.queueTimer !== null) return;
    this.queueTimer = setTimeout(() => {
      this.queueTimer = null;
      void this.broadcastQueue();
    }, QUEUE_STREAM_SNAPSHOT_DEBOUNCE_MS);
    this.queueTimer.unref();
  }

  private async broadcastQueue(): Promise<void> {
    const snapshot = await this.buildQueue();
    if (snapshot === null || this.sinks.size === 0) return;
    this.broadcast({ event: 'queue', snapshot });
  }

  /**
   * Builds the snapshot unless the cached one is still valid, and shares one read between viewers
   * that ask while it runs (a page reload is not a reason to query four times).
   */
  private async buildQueue(): Promise<QueueSnapshotDto | null> {
    if (!this.queueDirty && this.queueSnapshot !== null) return this.queueSnapshot;
    if (this.queueInFlight !== null) return this.queueInFlight;

    // Cleared before the read: a write that lands while the query runs must schedule another build,
    // otherwise the frame would carry the state that write replaced.
    this.queueDirty = false;
    this.queueInFlight = this.readQueue().finally(() => {
      this.queueInFlight = null;
      // A write that landed during the read left the flag set. Without this, its frame would wait
      // for the next change — the one case where "coalesce" could mean "forget".
      if (this.queueDirty && this.sinks.size > 0) this.onQueueMutation();
    });
    return this.queueInFlight;
  }

  private async readQueue(): Promise<QueueSnapshotDto | null> {
    try {
      const items = await this.items.list();
      this.queueRevision += 1;
      this.queueSnapshot = {
        revision: this.queueRevision,
        generatedAt: new Date().toISOString(),
        count: items.length,
        items,
      };
      return this.queueSnapshot;
    } catch (error) {
      // A failed read is not a fresh list: keep the flag set so the next attempt really queries.
      this.queueDirty = true;
      this.logger.warn(`queue snapshot failed: ${String(error)}`);
      return null;
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.sinks.size > 0) {
      this.failures += 1;
      try {
        const response = await fetch(
          `${this.hubUrl}/stream?topic=${encodeURIComponent(QUEUE_STREAM_TOPIC)}`,
          { signal, headers: { accept: 'text/event-stream' } },
        );
        if (!response.ok || response.body === null) {
          throw new Error(`hub stream answered ${response.status}`);
        }

        this.failures = 0;
        this.setHubState('live', 0);
        await this.consume(response.body, signal);
        if (signal.aborted) return;
        throw new Error('hub stream closed');
      } catch {
        if (signal.aborted) return;
        if (this.failures === 0) this.failures = 1;
        this.setHubState('reconnecting', this.failures);
        await sleep(backoffFor(this.failures), signal);
      }
    }
  }

  private async consume(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parser = createSseParser((frame) => this.handleFrame(frame));

    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) return;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // The abort already destroyed the socket; there is nothing left to cancel.
      }
      reader.releaseLock();
    }
  }

  private handleFrame(frame: SseFrame): void {
    if (frame.event === 'lag') {
      const skipped = parseSkipped(frame.data);
      if (skipped !== null) this.broadcast({ event: 'lag', skipped });
      return;
    }
    // `ready` is the hub's own greeting; the controller writes the browser-facing one.
    if (frame.event !== 'message') return;

    const envelope = parseEnvelope(frame.data);
    // A bad sample never becomes a screen and never replaces a good one.
    if (envelope === null) return;

    this.snapshot = envelope;
    this.broadcast({ event: 'progress', envelope });
  }

  private setHubState(state: HubState, attempts: number): void {
    if (this.state !== state) {
      this.logger.warn(`hub stream ${state} (attempt ${attempts})`);
      this.state = state;
    }
    this.broadcast({ event: 'hub', state, attempts });
  }

  private broadcast(frame: QueueStreamFrame): void {
    for (const sink of [...this.sinks]) {
      try {
        sink(frame);
      } catch (error) {
        this.logger.warn(`queue stream sink failed: ${String(error)}`);
      }
    }
  }
}
