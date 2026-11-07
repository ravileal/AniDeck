import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { QueueRepository } from '../db/ports.js';
import { QueueChangeNotifier } from './queue.change.notifier.js';

/**
 * T29.1 — the bus between the repository's write hook and the stream. It must forward to every
 * listener, tolerate one listener that throws, and make unsubscribing idempotent; anything else
 * (when to rebuild, what to send) belongs to the stream service.
 */

/** A repository that only knows `onMutation`, so the test can fire a write by hand. */
const fakeRepository = (): { queue: QueueRepository; write(): void; subscriptions(): number } => {
  let listener: (() => void) | null = null;
  let subscriptions = 0;
  const queue = {
    onMutation: (next: () => void): void => {
      listener = next;
      subscriptions += 1;
    },
  } as unknown as QueueRepository;

  return {
    queue,
    write: () => listener?.(),
    subscriptions: () => subscriptions,
  };
};

describe('QueueChangeNotifier', () => {
  it('wires itself to the repository once and forwards every write to every listener', () => {
    const repository = fakeRepository();
    const notifier = new QueueChangeNotifier(repository.queue);
    const first = vi.fn();
    const second = vi.fn();

    notifier.onChange(first);
    notifier.onChange(second);
    repository.write();

    expect(repository.subscriptions()).toBe(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('forwards a direct notify, which is how a change outside the repository is announced', () => {
    const repository = fakeRepository();
    const notifier = new QueueChangeNotifier(repository.queue);
    const listener = vi.fn();
    notifier.onChange(listener);

    notifier.notify();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('stops forwarding to an unsubscribed listener and survives a double unsubscribe', () => {
    const repository = fakeRepository();
    const notifier = new QueueChangeNotifier(repository.queue);
    const listener = vi.fn();
    const unsubscribe = notifier.onChange(listener);

    unsubscribe();
    unsubscribe();
    repository.write();

    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps calling the other listeners when one of them throws', () => {
    const repository = fakeRepository();
    const notifier = new QueueChangeNotifier(repository.queue);
    const broken = vi.fn(() => {
      throw new Error('listener boom');
    });
    const healthy = vi.fn();

    notifier.onChange(broken);
    notifier.onChange(healthy);
    expect(() => repository.write()).not.toThrow();

    expect(broken).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
  });
});
