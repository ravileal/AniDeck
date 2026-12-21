import 'reflect-metadata';
import type { EventPublisherPort, PublishResult } from '@ravileal/anideck-event-hub';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { QueueRepository } from '../db/ports.js';
import type { NewQueueItem, QueueItem, QueueState } from '../db/types.js';
import { createMemoryOutboxRepository } from '../../test/queue/outbox-memory.js';
import { classifyOutboxResult, outboxBackoffMs } from './outbox.policy.js';
import { OutboxService } from './outbox.service.js';
import type { OutboxClock } from './outbox.service.js';

/** Deterministic clock whose timers are observable and can be fired by the spec. */
class FakeClock implements OutboxClock {
  current = Date.parse('2026-12-19T03:00:00.000Z');
  timers: { id: number; at: number; delay: number; callback: () => void }[] = [];
  private nextId = 1;

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const timer = {
      id: this.nextId++,
      at: this.current + delayMs,
      delay: delayMs,
      callback,
    };
    this.timers.push(timer);
    return timer;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer !== handle);
  }

  async fireNext(): Promise<void> {
    const next = this.timers[0];
    if (next === undefined) throw new Error('no timer scheduled');
    this.timers = this.timers.slice(1);
    this.current = Math.max(this.current, next.at);
    next.callback();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const makeQueue = () => {
  const rows = new Map<string, QueueItem>();
  let created = 0;
  const queue = {
    async create(input: NewQueueItem): Promise<QueueItem> {
      created += 1;
      const item: QueueItem = {
        id: input.id ?? `queue-${created}`,
        seriesId: input.seriesId,
        releaseId: input.releaseId ?? null,
        season: input.season ?? 1,
        episodes: [...(input.episodes ?? [1])],
        magnet: input.magnet ?? null,
        torrentUrl: input.torrentUrl ?? null,
        infoHash: input.infoHash ?? null,
        state: input.state ?? 'queued',
        attempts: input.attempts ?? 0,
        lastError: null,
        queuePriority: 0,
        jumpedAt: null,
        createdAt: '2026-12-19T03:00:00.000Z',
        updatedAt: '2026-12-19T03:00:00.000Z',
      };
      rows.set(item.id, item);
      return { ...item };
    },
    async findById(id: string): Promise<QueueItem | null> {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    async transition(
      id: string,
      to: QueueState,
      options: { lastError?: string | null } = {},
    ): Promise<QueueItem | null> {
      const row = rows.get(id);
      if (row === undefined) return null;
      const updated = {
        ...row,
        state: to,
        lastError: options.lastError === undefined ? row.lastError : options.lastError,
      };
      rows.set(id, updated);
      return { ...updated };
    },
    async transitionFrom(
      id: string,
      expected: QueueState,
      to: QueueState,
      options: { lastError?: string | null } = {},
    ): Promise<QueueItem | null> {
      const row = rows.get(id);
      if (row === undefined || row.state !== expected) return null;
      const updated = {
        ...row,
        state: to,
        lastError: options.lastError === undefined ? row.lastError : options.lastError,
      };
      rows.set(id, updated);
      return { ...updated };
    },
  } as unknown as QueueRepository;
  return { queue, rows };
};

class ScriptedPublisher implements EventPublisherPort {
  readonly calls: { topic: string; options: unknown }[] = [];
  gate: Promise<void> | null = null;
  results: (PublishResult | Error)[] = [];
  defaultResult: PublishResult = { eventId: 500, status: 202 };

  queue(...results: (PublishResult | Error)[]): void {
    this.results.push(...results);
  }

  async publish(topic: string, _payload: unknown, options: unknown): Promise<PublishResult> {
    this.calls.push({ topic, options });
    if (this.gate !== null) await this.gate;
    const result = this.results.shift() ?? this.defaultResult;
    if (result instanceof Error) throw result;
    return { ...result, ...(result.eventId === 500 ? { eventId: 500 + this.calls.length } : {}) };
  }
}

const buildService = (
  configOverrides: Record<string, string> = {},
  publisher: ScriptedPublisher = new ScriptedPublisher(),
) => {
  const clock = new FakeClock();
  const { queue, rows } = makeQueue();
  const outboxRepository = createMemoryOutboxRepository(queue);
  const config = loadConfig({
    LIBRARY_PATH: '/library',
    ANIME_INPLACE: '0',
    ...configOverrides,
  });
  const service = new OutboxService({
    outbox: outboxRepository,
    queue,
    publisher,
    config,
    clock,
  });
  return { service, clock, queue, rows, publisher, outboxRepository, config };
};

const seedGrab = async (harness: ReturnType<typeof buildService>): Promise<QueueItem> => {
  const { item } = await harness.outboxRepository.enqueueWithQueueItem(
    { id: 'queue-outbox-1', seriesId: 1, releaseId: 5, season: 1, episodes: [3] },
    (queued) => ({ download_id: queued.id, season: queued.season, episodes: queued.episodes }),
    {
      outboxId: 'outbox-1',
      origin: 'grab',
      at: new Date(harness.clock.now()).toISOString(),
    },
  );
  return item;
};

describe('outbox policy', () => {
  it('classifies accepted numeric ids, permanent 4xx and retryable transport/5xx shapes', () => {
    expect(classifyOutboxResult({ eventId: 10, status: 202 })).toEqual({
      kind: 'delivered',
      eventId: 10,
      status: 202,
    });
    expect(classifyOutboxResult({ eventId: 10, status: 200 }).kind).toBe('delivered');
    expect(classifyOutboxResult({ eventId: null, status: 200 }).kind).toBe('retryable');
    expect(classifyOutboxResult({ eventId: null, status: 400 }).kind).toBe('permanent');
    expect(classifyOutboxResult({ eventId: null, status: 422 }).kind).toBe('permanent');
    for (const status of [0, 408, 429, 500, 503]) {
      expect(classifyOutboxResult({ eventId: null, status }).kind).toBe('retryable');
    }
  });

  it('computes capped exponential backoff by failed attempt number', () => {
    expect(outboxBackoffMs(1, 5_000, 3_600_000)).toBe(5_000);
    expect(outboxBackoffMs(2, 5_000, 3_600_000)).toBe(10_000);
    expect(outboxBackoffMs(3, 5_000, 3_600_000)).toBe(20_000);
    expect(outboxBackoffMs(20, 5_000, 3_600_000)).toBe(3_600_000);
  });
});

describe('OutboxService — timer, backoff, single-flight and cleanup', () => {
  it('schedules one timer for the persisted next_attempt_at, publishes on expiry and clears on destroy', async () => {
    const harness = buildService({
      OUTBOX_RETRY_BASE_MS: '5000',
      OUTBOX_RETRY_MAX_MS: '60000',
      OUTBOX_MAX_ATTEMPTS: '5',
    });
    harness.publisher.queue(
      { eventId: null, status: 0 },
      { eventId: null, status: 0 },
      {
        eventId: 700,
        status: 202,
      },
    );
    const item = await seedGrab(harness);

    await harness.service.attempt(item.id);
    await harness.service.wake();
    let outbox = await harness.outboxRepository.findByQueueItemId(item.id);
    expect(outbox).toMatchObject({ state: 'pending', attempts: 1 });
    expect(outbox?.nextAttemptAt).toBe('2026-12-19T03:00:05.000Z');
    expect(harness.clock.timers).toHaveLength(1);
    expect(harness.clock.timers[0]?.delay).toBe(5_000);
    await harness.service.wake();
    expect(harness.clock.timers).toHaveLength(1);

    // Firing the timer drains the failed row; second failure uses the doubled backoff.
    await harness.clock.fireNext();
    await harness.service.whenIdle();
    outbox = await harness.outboxRepository.findByQueueItemId(item.id);
    expect(outbox).toMatchObject({ state: 'pending', attempts: 2 });
    expect(outbox?.nextAttemptAt).toBe('2026-12-19T03:00:15.000Z');
    expect(harness.clock.timers).toHaveLength(1);
    expect(harness.clock.timers[0]?.delay).toBe(10_000);

    await harness.clock.fireNext();
    await harness.service.whenIdle();
    outbox = await harness.outboxRepository.findByQueueItemId(item.id);
    expect(outbox).toMatchObject({ state: 'delivered', attempts: 2, hubEventId: 700 });
    expect(harness.clock.timers).toEqual([]);
    expect(await harness.queue.findById(item.id)).toMatchObject({ state: 'published' });

    // A fresh pending row schedules one timer; destroy clears it.
    const second = buildService({ OUTBOX_RETRY_BASE_MS: '5000' });
    second.publisher.queue({ eventId: null, status: 0 });
    const seeded = await seedGrab(second);
    await second.service.attempt(seeded.id);
    await second.service.wake();
    expect(second.clock.timers).toHaveLength(1);
    second.service.onModuleDestroy();
    expect(second.clock.timers).toEqual([]);
  });

  it('coalesces concurrent attempts for the same item into one publish and one delivery row', async () => {
    const harness = buildService();
    const item = await seedGrab(harness);
    let release: () => void = () => undefined;
    harness.publisher.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = harness.service.attempt(item.id);
    const second = harness.service.attempt(item.id);
    expect(second).toBe(first);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.publisher.calls).toHaveLength(1);
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(a?.id).toBe(item.id);
    expect(b?.id).toBe(item.id);
    expect(harness.publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(
      1,
    );
    expect(harness.publisher.calls).toHaveLength(2);
    expect(await harness.outboxRepository.findByQueueItemId(item.id)).toMatchObject({
      state: 'delivered',
      attempts: 0,
    });
  });

  it('boot drains due rows only, leaving future rows scheduled', async () => {
    const harness = buildService({
      OUTBOX_RETRY_BASE_MS: '5000',
      OUTBOX_RETRY_MAX_MS: '60000',
    });
    const due = await seedGrab(harness);
    const future = await harness.queue.create({
      id: 'queue-future',
      seriesId: 1,
      releaseId: 6,
      season: 1,
      episodes: [4],
    });
    await harness.outboxRepository.enqueueWithQueueItem(
      { id: future.id, seriesId: 1, releaseId: 6, season: 1, episodes: [4] },
      (queued) => ({ download_id: queued.id }),
      {
        outboxId: 'outbox-future',
        origin: 'grab',
        at: new Date(harness.clock.now() + 60_000).toISOString(),
      },
    );

    await harness.service.onApplicationBootstrap();
    expect(harness.publisher.calls.map((call) => call.topic)).toEqual([
      'download.queued',
      'episode.grabbed',
    ]);
    expect(await harness.outboxRepository.findByQueueItemId(due.id)).toMatchObject({
      state: 'delivered',
    });
    expect(await harness.outboxRepository.findByQueueItemId(future.id)).toMatchObject({
      state: 'pending',
    });
    expect(harness.clock.timers).toHaveLength(1);
    expect(harness.clock.timers[0]?.delay).toBeGreaterThan(0);
    harness.service.onModuleDestroy();
  });

  it('never publishes a cancelled row and marks its outbox cancelled instead', async () => {
    const harness = buildService();
    const item = await seedGrab(harness);
    harness.rows.set(item.id, { ...item, state: 'cancelled', lastError: 'cancelled_by_user' });

    await harness.service.attempt(item.id);

    expect(harness.publisher.calls).toEqual([]);
    expect(await harness.outboxRepository.findByQueueItemId(item.id)).toMatchObject({
      state: 'cancelled',
    });
  });
});
