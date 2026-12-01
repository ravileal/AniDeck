import type { NewRelease, Release, ReleasePriceUpdate } from './types.js';

/**
 * The release port (task T1.1) — the rows an indexer feed leaves behind, and the rule's verdict on
 * them. Split out of `ports.ts`; that file re-exports it.
 */

export interface ReleaseRepository {
  insertMany(inputs: NewRelease[]): Promise<Release[]>;
  /**
   * Idempotent persistence for feed items (T9.7): identity is `(series_id, guid)`. A known item is
   * updated in place (same `id`, so `queue_items.release_id` keeps pointing at it) and a missing one
   * is inserted. Returns the persisted rows in input order.
   */
  upsertMany(inputs: NewRelease[]): Promise<Release[]>;
  /**
   * Persisted releases for a series, ordered exactly as the endpoint must return them:
   * accepted → unsure → rejected, then score desc, then seeders desc, with a row whose indexer
   * reported no count (`null`) behind every measured one (T23.1, T34.1). Note that the **served**
   * list additionally drops the dead rows (`seeders = 0`) — this repository method keeps them.
   */
  listBySeries(seriesId: number): Promise<Release[]>;
  findById(id: number): Promise<Release | null>;
  /**
   * Rewrites the rule's verdict for stored rows (T18.6): `parsed`, `score`, `verdict`,
   * `rejected_reason` and `reasons` by id, all in one transaction. It never touches `fetched_at`
   * (the TTL and the feed's tiebreak), the title, seeders, size or category — those are the feed's
   * facts, not the running rule's. Returns the number of rows actually updated.
   */
  updatePrice(updates: readonly ReleasePriceUpdate[]): Promise<number>;
  /** TTL cleanup (plan §4: releases are ephemeral, 7 days). Returns the number of deleted rows. */
  deleteExpired(olderThanDays?: number, now?: Date): Promise<number>;
  deleteBySeries(seriesId: number): Promise<number>;
  count(): Promise<number>;
}
