import { createSseParser } from '../common/sse.js';
import type { SseFrame } from '../common/sse.js';
import { toDownloadProgressDto } from './dto/download-progress.dto.js';
import type { DownloadProgressDto } from './dto/download-progress.dto.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';

/**
 * The frames and pure parsers of `/queue`'s live feed (tasks T24.1 and T29.1).
 *
 * Split out of `queue.stream.service.ts`, which re-exports all of it: the wire frames the browser
 * reads, the upstream topic and retry constants, the reader that drains the hub's SSE body, and the
 * two parsers that turn one frame into a typed sample — or into `null`, so a bad sample never
 * becomes a screen.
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

export type Sink = (frame: QueueStreamFrame) => void;
export type HubState = 'live' | 'reconnecting' | 'down';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Resolves after `ms`, or immediately once `signal` aborts; the timer is always cleared. */
export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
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
export const backoffFor = (attempt: number): number =>
  QUEUE_STREAM_BACKOFF_MS[Math.min(attempt - 1, QUEUE_STREAM_BACKOFF_MS.length - 1)] ??
  QUEUE_STREAM_BACKOFF_MS[0];

/** One `download.progress` sample, or `null` when the frame is not the documented envelope. */
export const parseEnvelope = (data: string): ProgressEnvelopeDto | null => {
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

/**
 * Drains the hub's SSE body into `onFrame` until the stream ends or `signal` aborts. The reader is
 * always released: an abort already destroyed the socket, so cancelling a dead reader is not an
 * error, and a leaked lock would keep the next connection from opening.
 */
export const readSse = async (
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onFrame: (frame: SseFrame) => void,
): Promise<void> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onFrame);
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
};

/** The `skipped` count of a `lag` frame, or `null` when the frame does not carry one. */
export const parseSkipped = (data: string): number | null => {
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
