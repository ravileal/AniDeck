/**
 * Request pacing for AniList (task T2.1): at most one outbound request per `minIntervalMs`
 * (700 ms ≈ 85 req/min, just under AniList's documented 90/min budget). No dependency, no timer:
 * requests are chained onto a single promise so they run strictly in submission order, which also
 * keeps a burst of UI searches from arriving at AniList at the same instant.
 *
 * `now` and `sleep` are injectable so the tests assert the spacing against a fake clock instead of
 * actually waiting 700 ms per call.
 */

export const DEFAULT_MIN_INTERVAL_MS = 700;

export interface RequestQueueOptions {
  /** Minimum gap between the *starts* of two tasks. Default 700 ms. */
  minIntervalMs?: number;
  /** Injectable clock (ms). Default `Date.now`. */
  now?: () => number;
  /** Injectable wait. Default `setTimeout`. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class RequestQueue {
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Tail of the chain; never rejects, so one failed task cannot cancel the queue. */
  private tail: Promise<unknown> = Promise.resolve();
  private lastStartedAt: number | null = null;
  private queued = 0;
  private waits = 0;
  private totalWaitMs = 0;

  constructor(options: RequestQueueOptions = {}) {
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** Tasks submitted and not finished yet (waiting plus running). */
  get pending(): number {
    return this.queued;
  }

  /** Test/observability counters: how often and how long the queue delayed a task. */
  get stats(): { readonly waits: number; readonly totalWaitMs: number } {
    return { waits: this.waits, totalWaitMs: this.totalWaitMs };
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    this.queued += 1;

    const scheduled = this.tail.then(async (): Promise<T> => {
      if (this.lastStartedAt !== null) {
        const wait = this.minIntervalMs - (this.now() - this.lastStartedAt);
        if (wait > 0) {
          this.waits += 1;
          this.totalWaitMs += wait;
          await this.sleep(wait);
        }
      }
      this.lastStartedAt = this.now();
      try {
        return await task();
      } finally {
        this.queued -= 1;
      }
    });

    // Swallow the rejection for the chain only; the caller still sees it through `scheduled`.
    this.tail = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  }
}
