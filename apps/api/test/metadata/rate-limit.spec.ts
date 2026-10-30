/**
 * `RequestQueue` in isolation: outbound requests are spaced 700 ms apart, keep submission order,
 * and one failure cannot stall the queue. The fake clock makes these assertions exact instead of
 * "roughly one second", which is what a real `setTimeout` test would have to settle for.
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_MIN_INTERVAL_MS, RequestQueue } from '../../src/metadata/index.js';
import { FakeClock } from './helpers.js';

const makeQueue = (clock: FakeClock, options: { minIntervalMs?: number } = {}): RequestQueue =>
  new RequestQueue({
    minIntervalMs: options.minIntervalMs,
    now: clock.now,
    sleep: clock.sleep,
  });

describe('RequestQueue', () => {
  it('paces requests at the documented 700 ms minimum', () => {
    expect(DEFAULT_MIN_INTERVAL_MS).toBe(700);
  });

  it('delays the second and third task by the remaining interval', async () => {
    const clock = new FakeClock();
    const queue = makeQueue(clock);
    const startedAt: number[] = [];

    const task = async (): Promise<void> => {
      startedAt.push(clock.ms);
    };

    await Promise.all([queue.run(task), queue.run(task), queue.run(task)]);

    expect(startedAt).toEqual([1_000_000, 1_000_700, 1_001_400]);
    expect(clock.sleeps).toEqual([700, 700]);
    expect(queue.stats).toEqual({ waits: 2, totalWaitMs: 1400 });
  });

  it('runs tasks strictly in submission order even when later ones are faster', async () => {
    const clock = new FakeClock();
    const queue = makeQueue(clock, { minIntervalMs: 0 });
    const order: string[] = [];

    const slow = queue.run(async () => {
      await clock.sleep(30);
      order.push('slow');
    });
    const fast = queue.run(async () => {
      order.push('fast');
    });

    await Promise.all([slow, fast]);

    expect(order).toEqual(['slow', 'fast']);
  });

  it('survives a rejected task without cancelling the queue', async () => {
    const clock = new FakeClock();
    const queue = makeQueue(clock, { minIntervalMs: 0 });

    const failing = queue.run(async () => {
      throw new Error('boom');
    });
    const following = queue.run(async () => 'ok');

    await expect(failing).rejects.toThrow('boom');
    await expect(following).resolves.toBe('ok');
    expect(queue.pending).toBe(0);
  });

  it('does not wait when the minimum interval is zero', async () => {
    const clock = new FakeClock();
    const queue = makeQueue(clock, { minIntervalMs: 0 });

    await queue.run(async () => undefined);
    await queue.run(async () => undefined);

    expect(clock.sleeps).toEqual([]);
    expect(queue.stats.waits).toBe(0);
  });

  it('reports its pending count while a task is in flight', async () => {
    const clock = new FakeClock();
    const queue = makeQueue(clock, { minIntervalMs: 0 });

    const running = queue.run(async () => {
      await Promise.resolve();
    });
    expect(queue.pending).toBe(1);
    await running;
    expect(queue.pending).toBe(0);
  });
});
