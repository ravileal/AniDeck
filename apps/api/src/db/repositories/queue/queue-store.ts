import type { Knex } from 'knex';

/**
 * What a queue write and a queue read share: the client and the DTO-invalidation hook.
 *
 * The repository used to be one 800-line class whose every method reached into `this.db` and called
 * its own `mutated()`. Split by concern, each store keeps that exact body — same SQL, same
 * parameter order, same transaction boundaries — over an inherited `db` and `mutated()`.
 */
export abstract class QueueStore {
  constructor(
    protected readonly db: Knex,
    private readonly notify: () => void,
  ) {}

  /**
   * Reports one write that may have changed the DTO. Called after the row is durable and, where the
   * method reads the row back, after that read — the list the stream rebuilds must see the committed
   * value, not the one it replaced. A throwing listener never fails the write it was reporting.
   */
  protected mutated(): void {
    try {
      this.notify();
    } catch {
      // Reporting is best-effort: the write already happened and must not be rolled back by it.
    }
  }
}
