import type { Knex } from 'knex';
import {
  extractInsertedId,
  nowIso,
  parseVerdict,
  readCount,
  toObjectJson,
  toStringArrayJson,
} from '../codec.js';
import type { ReleaseRepository } from '../ports.js';
import { mapRelease } from '../rows.js';
import type { ReleaseRow } from '../rows.js';
import type { NewRelease, Release, ReleasePriceUpdate, ReleaseVerdict } from '../types.js';
import { subsRank } from '../../series/series.selection.js';

const TABLE = 'releases';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Rejected releases sort last but stay visible: the UI explains verdicts, it does not hide them. */
const VERDICT_RANK: Record<ReleaseVerdict, number> = {
  accepted: 0,
  unsure: 1,
  rejected: 2,
};

/**
 * knex implementation of `ReleaseRepository`.
 *
 * `fetched_at` is an ISO-8601 UTC string, so the 7-day TTL is a lexicographic comparison on TEXT
 * rather than a SQLite date function — that keeps the query portable if the driver ever changes.
 */
export class KnexReleaseRepository implements ReleaseRepository {
  constructor(private readonly db: Knex) {}

  async insertMany(inputs: NewRelease[]): Promise<Release[]> {
    if (inputs.length === 0) return [];
    const fetchedAt = nowIso();
    const ids: number[] = [];

    await this.db.transaction(async (trx) => {
      for (const input of inputs) {
        const result: unknown = await trx(TABLE).insert(toRow(input, fetchedAt));
        ids.push(extractInsertedId(result));
      }
    });

    return this.readInInputOrder(ids);
  }

  /**
   * One row per feed item (T9.7). Identity is `(series_id, guid)`: a known item is updated in place
   * so `queue_items.release_id` keeps pointing at the same release, and a new one is inserted. The
   * whole batch shares one transaction and the returned array follows the input order.
   */
  async upsertMany(inputs: NewRelease[]): Promise<Release[]> {
    if (inputs.length === 0) return [];
    const fetchedAt = nowIso();
    const ids: number[] = [];

    await this.db.transaction(async (trx) => {
      for (const input of inputs) {
        const existing = await trx<ReleaseRow>(TABLE)
          .select('id')
          .where('series_id', input.seriesId)
          .andWhere('guid', input.guid)
          .orderBy('id', 'asc')
          .first();

        if (existing === undefined) {
          const result: unknown = await trx(TABLE).insert(toRow(input, fetchedAt));
          ids.push(extractInsertedId(result));
          continue;
        }

        // `indexer`, `series_id` and `guid` are not part of the update: the feed item is the same.
        await trx(TABLE)
          .where('id', existing.id)
          .update({
            title: input.title,
            info_hash: input.infoHash ?? null,
            size: input.size,
            seeders: input.seeders ?? null,
            category: input.category ?? null,
            parsed: toObjectJson(input.parsed),
            score: input.score ?? 0,
            verdict: parseVerdict(input.verdict),
            rejected_reason: input.rejectedReason ?? null,
            reasons: toStringArrayJson(input.reasons),
            published_at: input.publishedAt ?? null,
            fetched_at: input.fetchedAt ?? fetchedAt,
          });
        ids.push(existing.id);
      }
    });

    return this.readInInputOrder(ids);
  }

  async listBySeries(seriesId: number): Promise<Release[]> {
    const rows = await this.db<ReleaseRow>(TABLE).where('series_id', seriesId);
    return rows.map(mapRelease).sort(compareReleases);
  }

  async findById(id: number): Promise<Release | null> {
    const row = await this.db<ReleaseRow>(TABLE).where('id', id).first();
    return row ? mapRelease(row) : null;
  }

  /**
   * Rewrites the rule's verdict for stored rows (T18.6). One transaction for the whole pass; only
   * the five rule-owned columns move, so the feed's facts and `fetched_at` stay exactly as stored.
   */
  async updatePrice(updates: readonly ReleasePriceUpdate[]): Promise<number> {
    if (updates.length === 0) return 0;

    let written = 0;
    await this.db.transaction(async (trx) => {
      for (const update of updates) {
        const changed: number = await trx(TABLE)
          .where('id', update.id)
          .update({
            parsed: toObjectJson(update.parsed),
            score: update.score,
            verdict: parseVerdict(update.verdict),
            rejected_reason: update.rejectedReason,
            reasons: toStringArrayJson(update.reasons),
          });
        written += changed;
      }
    });
    return written;
  }

  async deleteExpired(olderThanDays = 7, now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - olderThanDays * DAY_MS).toISOString();
    return this.db(TABLE).where('fetched_at', '<', cutoff).del();
  }

  async deleteBySeries(seriesId: number): Promise<number> {
    return this.db(TABLE).where('series_id', seriesId).del();
  }

  async count(): Promise<number> {
    return readCount(await this.db(TABLE).count({ total: '*' }));
  }

  /**
   * Reads the written rows back in the order the ids were collected, which is the caller's input
   * order. Duplicated ids (same feed item twice in one batch) repeat the row instead of collapsing.
   */
  private async readInInputOrder(ids: readonly number[]): Promise<Release[]> {
    if (ids.length === 0) return [];
    const rows = await this.db<ReleaseRow>(TABLE).whereIn('id', ids);
    const byId = new Map(rows.map((row) => [row.id, mapRelease(row)]));
    return ids.map((id) => {
      const release = byId.get(id);
      if (release === undefined) throw new Error(`release ${id} was not readable after the write`);
      return release;
    });
  }
}

/** Column shape shared by `insertMany` and `upsertMany`; `fetchedAt` is resolved once per batch. */
const toRow = (input: NewRelease, fetchedAt: string) => ({
  series_id: input.seriesId,
  indexer: input.indexer,
  title: input.title,
  guid: input.guid,
  info_hash: input.infoHash ?? null,
  size: input.size,
  seeders: input.seeders ?? null,
  category: input.category ?? null,
  parsed: toObjectJson(input.parsed),
  score: input.score ?? 0,
  verdict: parseVerdict(input.verdict),
  rejected_reason: input.rejectedReason ?? null,
  reasons: toStringArrayJson(input.reasons),
  published_at: input.publishedAt ?? null,
  fetched_at: input.fetchedAt ?? fetchedAt,
});

const compareReleases = (left: Release, right: Release): number => {
  const byVerdict = VERDICT_RANK[left.verdict] - VERDICT_RANK[right.verdict];
  if (byVerdict !== 0) return byVerdict;
  // Language leads the points (T26.1): the list the options screen reads must agree with the grab.
  const bySubs = subsRank(right.parsed.subs) - subsRank(left.parsed.subs);
  if (bySubs !== 0) return bySubs;
  if (left.score !== right.score) return right.score - left.score;
  if (left.seeders !== right.seeders) {
    // Unknown seeders are not "zero": they sort last, behind any measured count (T23.1).
    if (left.seeders === null) return 1;
    if (right.seeders === null) return -1;
    return right.seeders - left.seeders;
  }
  return left.id - right.id;
};
