import { Inject, Injectable, Logger } from '@nestjs/common';
import { createSseParser } from '../common/sse.js';
import type { SseFrame } from '../common/sse.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { toDownloadProgressDto } from './dto/download-progress.dto.js';
import type { DownloadProgressDto } from './dto/download-progress.dto.js';

/**
 * One shared subscription to the hub's live `download.progress` topic (task T24.1).
 *
 * The hub is not reachable from a browser (it lives on the stack network) and its stream has no
 * replay and no retry, so a browser that connects late sees nothing until the next tick. The api
 * therefore holds exactly one upstream `GET /stream?topic=download.progress` for every viewer,
 * remembers the last sample and re-emits it from the controller: N tabs cost one hub connection,
 * and a late tab still gets a picture at once.
 *
 * The first viewer opens the fetch; the last unsubscribe aborts it and cancels the reader, so no
 * timer or socket survives an empty viewer set (there is no shutdown hook to get wrong). A
 * transport error, a non-2xx answer or an unexpected close is reported as `hub reconnecting` and
 * retried with the declared backoff while anyone is still watching; the loop never throws out.
 */

export const QUEUE_STREAM_TOPIC = 'download.progress';
export const QUEUE_STREAM_BACKOFF_MS = [1000, 2000, 5000] as const;

export interface ProgressEnvelopeDto {
  topic: string;
  seq: number;
  receivedAt: string;
  payload: DownloadProgressDto;
}

export type QueueStreamFrame =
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

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.hubUrl = config.hubUrl.replace(/\/+$/, '');
  }

  subscribe(sink: Sink): () => void {
    this.sinks.add(sink);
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
