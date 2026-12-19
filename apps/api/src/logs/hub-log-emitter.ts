import { fetchWithTrace } from '../common/trace-fetch.js';

/**
 * Best-effort bridge from the api's Nest logger to the hub logs API (spec 58).
 *
 * Records are buffered only transiently in memory: batches are posted asynchronously to
 * `POST ${HUB_URL}/logs` with the scoped `x-log-token`, never blocking a request and never
 * throwing when the hub is down or slow. The queue is bounded (oldest records are dropped) and
 * failed batches are discarded; the hub remains the single source of truth for logs.
 */

export type HubLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type HubLogService = 'anideck';

export interface HubLogInput {
  module: string;
  level: HubLogLevel;
  message: string;
  attrs?: Record<string, unknown>;
}

export interface HubLogRecord extends Omit<HubLogInput, 'attrs'> {
  ts: string;
  service: HubLogService;
  attrs?: Record<string, unknown>;
}

export type HubLogFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface HubLogEmitterOptions {
  hubUrl: string;
  token: string;
  fetchImpl?: HubLogFetch;
  now?: () => Date;
  batchSize?: number;
  flushIntervalMs?: number;
  timeoutMs?: number;
  maxQueueSize?: number;
}

export const HUB_LOG_BATCH_SIZE = 50;
export const HUB_LOG_FLUSH_INTERVAL_MS = 1_000;
export const HUB_LOG_TIMEOUT_MS = 2_000;
export const HUB_LOG_MAX_QUEUE = 500;
export const HUB_LOG_MAX_MESSAGE_BYTES = 16 * 1024;
const REDACTED = '[REDACTED]';

const positiveInt = (value: number | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;

const truncateUtf8 = (value: string, maxBytes: number): string => {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  const sliced = Buffer.from(value, 'utf8').subarray(0, maxBytes).toString('utf8');
  return sliced.replace(/\uFFFD+$/u, '');
};

export class HubLogEmitter {
  private readonly hubUrl: string;
  private readonly token: string;
  private readonly fetchImpl: HubLogFetch;
  private readonly now: () => Date;
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly maxQueueSize: number;
  private readonly queue: HubLogRecord[] = [];
  private dropped = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;

  constructor(options: HubLogEmitterOptions) {
    this.hubUrl = options.hubUrl.replace(/\/+$/, '');
    this.token = options.token.trim();
    this.fetchImpl = options.fetchImpl ?? fetchWithTrace;
    this.now = options.now ?? (() => new Date());
    this.batchSize = positiveInt(options.batchSize, HUB_LOG_BATCH_SIZE);
    this.flushIntervalMs = positiveInt(options.flushIntervalMs, HUB_LOG_FLUSH_INTERVAL_MS);
    this.timeoutMs = positiveInt(options.timeoutMs, HUB_LOG_TIMEOUT_MS);
    this.maxQueueSize = positiveInt(options.maxQueueSize, HUB_LOG_MAX_QUEUE);
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  /** Adds one record without blocking; token empty disables forwarding entirely. */
  emit(input: HubLogInput): void {
    if (this.token === '') return;
    const message = truncateUtf8(this.scrub(input.message), HUB_LOG_MAX_MESSAGE_BYTES);
    const record: HubLogRecord = {
      ts: this.now().toISOString(),
      service: 'anideck',
      module: input.module,
      level: input.level,
      message,
    };
    if (input.attrs !== undefined) record.attrs = this.scrubAttrs(input.attrs);

    if (this.queue.length >= this.maxQueueSize) {
      this.queue.shift();
      this.dropped += 1;
    }
    this.queue.push(record);
    if (this.queue.length >= this.batchSize) void this.flush();
    else this.schedule();
  }

  /** Drains what is queued in batches; always resolves (transport failures are swallowed). */
  async flush(): Promise<void> {
    this.clearTimer();
    if (this.token === '') return;
    while (this.flushing !== null) await this.flushing;
    if (this.queue.length === 0) return;

    const pending = this.queue.splice(0, this.queue.length);
    const work = this.sendAll(pending);
    this.flushing = work;
    try {
      await work;
    } finally {
      if (this.flushing === work) this.flushing = null;
      if (this.queue.length > 0) this.schedule();
    }
  }

  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.flushIntervalMs);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private async sendAll(records: readonly HubLogRecord[]): Promise<void> {
    for (let offset = 0; offset < records.length; offset += this.batchSize) {
      await this.sendBatch(records.slice(offset, offset + this.batchSize));
    }
  }

  /** One best-effort POST; every failure (network, timeout, non-2xx, bad JSON) is swallowed. */
  private async sendBatch(batch: readonly HubLogRecord[]): Promise<void> {
    try {
      const response = await this.fetchImpl(`${this.hubUrl}/logs`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-log-token': this.token,
        },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      await response.arrayBuffer().catch(() => undefined);
    } catch {
      // Best-effort only: never log from the emitter (no recursion) and never throw at callers.
    }
  }

  private scrub(value: string): string {
    return this.token === '' ? value : value.split(this.token).join(REDACTED);
  }

  private scrubAttrs(value: Record<string, unknown>): Record<string, unknown> {
    const visit = (item: unknown): unknown => {
      if (typeof item === 'string') return this.scrub(item);
      if (Array.isArray(item)) return item.map(visit);
      if (typeof item === 'object' && item !== null) {
        return Object.fromEntries(
          Object.entries(item as Record<string, unknown>).map(([key, child]) => [
            this.scrub(key),
            visit(child),
          ]),
        );
      }
      return item;
    };
    return visit(value) as Record<string, unknown>;
  }
}
