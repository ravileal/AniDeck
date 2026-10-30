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
import type { NewRelease, Release, ReleaseVerdict } from '../types.js';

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
        const row = {
          series_id: input.seriesId,
          indexer: input.indexer,
          title: input.title,
          guid: input.guid,
          info_hash: input.infoHash ?? null,
          size: input.size,
          seeders: input.seeders ?? 0,
          category: input.category ?? null,
          parsed: toObjectJson(input.parsed),
          score: input.score ?? 0,
          verdict: parseVerdict(input.verdict),
          rejected_reason: input.rejectedReason ?? null,
          reasons: toStringArrayJson(input.reasons),
          fetched_at: input.fetchedAt ?? fetchedAt,
        };
        const result: unknown = await trx(TABLE).insert(row);
        ids.push(extractInsertedId(result));
      }
    });

    if (ids.length === 0) return [];
    const rows = await this.db<ReleaseRow>(TABLE).whereIn('id', ids).orderBy('id', 'asc');
    return rows.map(mapRelease);
  }

  async listBySeries(seriesId: number): Promise<Release[]> {
    const rows = await this.db<ReleaseRow>(TABLE).where('series_id', seriesId);
    return rows.map(mapRelease).sort(compareReleases);
  }

  async findById(id: number): Promise<Release | null> {
    const row = await this.db<ReleaseRow>(TABLE).where('id', id).first();
    return row ? mapRelease(row) : null;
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
}

const compareReleases = (left: Release, right: Release): number => {
  const byVerdict = VERDICT_RANK[left.verdict] - VERDICT_RANK[right.verdict];
  if (byVerdict !== 0) return byVerdict;
  if (left.score !== right.score) return right.score - left.score;
  if (left.seeders !== right.seeders) return right.seeders - left.seeders;
  return left.id - right.id;
};
