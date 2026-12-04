import type { Knex } from 'knex';
import { readCount } from '../../codec.js';
import { mapSeries } from '../../rows.js';
import type { SeriesRow } from '../../rows.js';
import type { Series, SeriesFilter } from '../../types.js';

export const TABLE = 'series';

/**
 * T42 — how many stored rows the local search may return before ranking. The route's own limit is
 * 10 (max 20), and a candidate list this size is enough for the ranking to find the right row
 * without asking SQLite for the whole library on every keystroke's final search.
 */
export const SEARCH_CANDIDATE_CAP = 50;

/** The read side of `series`: the row lookups, the local search and the backfill work list. */
export class SeriesReads {
  constructor(private readonly db: Knex) {}

  async list(filter: SeriesFilter = {}): Promise<Series[]> {
    const query = this.db<SeriesRow>(TABLE).select('*');
    if (typeof filter.monitored === 'boolean') {
      query.where('monitored', filter.monitored ? 1 : 0);
    }
    const rows = await query.orderBy('id', 'asc');
    return rows.map(mapSeries);
  }

  async findById(id: number): Promise<Series | null> {
    const row = await this.db<SeriesRow>(TABLE).where('id', id).first();
    return row ? mapSeries(row) : null;
  }

  async findByAnilistId(anilistId: number): Promise<Series | null> {
    const row = await this.db<SeriesRow>(TABLE).where('anilist_id', anilistId).first();
    return row ? mapSeries(row) : null;
  }

  /**
   * T42 — the local fallback of the metadata search.
   *
   * Every token must appear in **one** of the four title columns (or anywhere inside the JSON
   * `synonyms` text, which is why `Bloom Into You` stored as a synonym is found by its own words).
   * Tokens are normalised by `tokenizeQuery` before they arrive; the extra sanitisation here is the
   * SQL boundary's own guard — `%`, `_` and `\` are LIKE metacharacters, not text, so a token can
   * never become a wildcard. Case is handled by SQLite's `LIKE` (ASCII case-insensitive), while a
   * non-Latin title is an exact substring either way.
   */
  async searchTitles(tokens: readonly string[], limit: number): Promise<Series[]> {
    const cleaned = [
      ...new Set(
        tokens.map((token) => token.replace(/[%_\\]/g, ' ').trim()).filter((token) => token !== ''),
      ),
    ];
    if (cleaned.length === 0) return [];

    const capped = Math.max(0, Math.min(Math.trunc(limit), SEARCH_CANDIDATE_CAP));
    if (capped === 0) return [];

    const rows = await this.db<SeriesRow>(TABLE)
      .select('*')
      .where((query) => {
        for (const token of cleaned) {
          const like = `%${token}%`;
          query.where((column) => {
            column
              .where('title_romaji', 'like', like)
              .orWhere('title_english', 'like', like)
              .orWhere('title_native', 'like', like)
              .orWhere('synonyms', 'like', like);
          });
        }
      })
      .orderBy('id', 'asc')
      .limit(capped);
    return rows.map(mapSeries);
  }

  /**
   * The series whose AniList appearance (or pt-BR synopsis) was never stored, newest id first —
   * the batch backfill's work list.
   *
   * The predicate is the contract: `banner_image IS NULL` **or** `genres` that is `NULL`, `''` or
   * the empty JSON array `'[]'`, **or** an original synopsis with no pt-BR translation yet (T41).
   * The last leg is deliberately grouped: a row with neither a banner nor a genre and no synopsis at
   * all must not become a candidate forever just because `description_pt` is `NULL` — only a
   * *present* original is translatable. No status filter at all — a `FINISHED` show never airs
   * another episode, so the airing scan never asks AniList about it, and that is exactly how nine
   * of ten library rows were left without a banner. Ordered by id so repeated runs walk the library
   * in a stable order, and capped by `limit` so one call is a bounded number of AniList requests.
   */
  async listNeedingMetadata(limit: number): Promise<Series[]> {
    const rows = await this.db<SeriesRow>(TABLE)
      .select('*')
      // An adopted row whose metadata is still pending has a synthetic negative id: AniList cannot
      // answer for it, so it is not a refresh candidate (it would fail on every run, forever).
      .where('anilist_id', '>', 0)
      .where((query) => {
        query
          .whereNull('banner_image')
          .orWhereNull('genres')
          .orWhere('genres', '')
          .orWhere('genres', '[]')
          .orWhere((translatable) =>
            translatable.whereNotNull('description').whereNull('description_pt'),
          );
      })
      .orderBy('id', 'asc')
      .limit(Math.max(0, Math.trunc(limit)));
    return rows.map(mapSeries);
  }

  /** How many rows {@link listNeedingMetadata} would still answer — the backfill's `remaining`. */
  async countNeedingMetadata(): Promise<number> {
    const result: unknown = await this.db(TABLE)
      .count({ total: '*' })
      // Same rule as `listNeedingMetadata`: a pending (negative-id) row is never a candidate.
      .where('anilist_id', '>', 0)
      .where((query) => {
        query
          .whereNull('banner_image')
          .orWhereNull('genres')
          .orWhere('genres', '')
          .orWhere('genres', '[]')
          .orWhere((translatable) =>
            translatable.whereNotNull('description').whereNull('description_pt'),
          );
      });
    return readCount(result);
  }

  async count(): Promise<number> {
    return readCount(await this.db(TABLE).count({ total: '*' }));
  }
}
