import { Inject, Injectable } from '@nestjs/common';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';

/**
 * "The queue changed" bus (task T29.1).
 *
 * The queue screen stopped polling, so every state change has to reach the browser as a frame
 * instead of waiting for the next `GET /api/v1/queue`. The signal comes from the repository itself
 * (`QueueRepository.onMutation`), which is the only place that knows a row was written: a new
 * mutation path is covered the day it is written, and no service has to remember to announce itself.
 *
 * The notifier is deliberately dumb — it forwards, it does not read the database, debounce or
 * format anything. The reader (the stream service) decides when to build the snapshot and who to
 * send it to, and a listener that throws never breaks the write that triggered it. A listener
 * registered twice is still one listener: the registry is a `Set`.
 */
@Injectable()
export class QueueChangeNotifier {
  private readonly listeners = new Set<() => void>();

  constructor(@Inject(QUEUE_REPOSITORY) queue: QueueRepository) {
    queue.onMutation(() => this.notify());
  }

  /** Registers a listener; the returned function removes it and is safe to call twice. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Announces one change to every listener. Call sites that change what the screen shows without
   * going through the repository (the on-demand progress tick, for instance) use this directly.
   */
  notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // One broken listener must not stop the others, and must never fail the write it reports.
      }
    }
  }
}
