import type { Knex } from 'knex';
import type { AiringState } from '../../series/series.airing.js';
import {
  extractInsertedId,
  isUniqueViolation,
  nowIso,
  readCount,
  toBooleanFlag,
  toStringArrayJson,
} from '../codec.js';
import { DuplicateAnilistIdError } from '../errors.js';
import type { SeriesRepository } from '../ports.js';
import { mapSeries } from '../rows.js';
import type { SeriesRow } from '../rows.js';
import type {
  DescriptionTranslation,
  NewSeries,
  Series,
  SeriesFilter,
  SeriesMetadataFacts,
  SeriesUpdate,
} from '../types.js';

const TABLE = 'series';

/**
 * T42 — how many stored rows the local search may return before ranking. The route's own limit is
 * 10 (max 20), and a candidate list this size is enough for the ranking to find the right row
 * without asking SQLite for the whole library on every keystroke's final search.
 */
export const SEARCH_CANDIDATE_CAP = 50;

/** knex implementation of `SeriesRepository`; pure class, no Nest imports. */
export class KnexSeriesRepository implements SeriesRepository {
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

  async create(input: NewSeries): Promise<Series> {
    const existing = await this.findByAnilistId(input.anilistId);
    if (existing) throw new DuplicateAnilistIdError(input.anilistId);

    const row = {
      anilist_id: input.anilistId,
      mal_id: input.malId ?? null,
      title_romaji: input.titleRomaji,
      title_english: input.titleEnglish ?? null,
      title_native: input.titleNative ?? null,
      synonyms: toStringArrayJson(input.synonyms),
      format: input.format,
      year: input.year ?? null,
      episodes_total: input.episodesTotal ?? null,
      root_folder: input.rootFolder,
      monitored: toBooleanFlag(input.monitored, true),
      auto_download: toBooleanFlag(input.autoDownload, true),
      cover_image: input.coverImage ?? null,
      banner_image: input.bannerImage ?? null,
      genres: toStringArrayJson(input.genres),
      studios: toStringArrayJson(input.studios),
      average_score: input.averageScore ?? null,
      description: input.description ?? null,
      description_pt: input.descriptionPt ?? null,
      description_translated_at: input.descriptionTranslatedAt ?? null,
      season_index: input.seasonIndex ?? 1,
      airing_status: input.airingStatus ?? null,
      next_episode_number: input.nextEpisodeNumber ?? null,
      next_episode_at: input.nextEpisodeAt ?? null,
      created_at: nowIso(),
    };

    try {
      const result: unknown = await this.db(TABLE).insert(row);
      const id = extractInsertedId(result);
      const created = await this.findById(id);
      if (!created) throw new Error('series insert succeeded but the row cannot be read back');
      return created;
    } catch (error) {
      // Race between the pre-check above and the insert: the unique index is the real guard.
      if (isUniqueViolation(error)) throw new DuplicateAnilistIdError(input.anilistId);
      throw error;
    }
  }

  async update(id: number, patch: SeriesUpdate): Promise<Series | null> {
    const changes: Record<string, string | number | null> = {};
    if (patch.titleRomaji !== undefined) changes.title_romaji = patch.titleRomaji;
    if (patch.rootFolder !== undefined) changes.root_folder = patch.rootFolder;
    if (patch.monitored !== undefined) changes.monitored = toBooleanFlag(patch.monitored, true);
    if (patch.autoDownload !== undefined) {
      changes.auto_download = toBooleanFlag(patch.autoDownload, true);
    }
    if (patch.seasonIndex !== undefined) changes.season_index = patch.seasonIndex;
    if (patch.scoreProfile !== undefined) {
      changes.score_profile =
        patch.scoreProfile === null ? null : JSON.stringify(patch.scoreProfile);
    }

    if (Object.keys(changes).length > 0) {
      await this.db(TABLE).where('id', id).update(changes);
    }
    return this.findById(id);
  }

  /**
   * Overwrites the three derived airing columns (task T10.1). The read-back is the authority on
   * "no row matched": `findById` answers `null` exactly when the series is gone, the same way
   * `update` decides it.
   */
  async updateAiring(id: number, airing: AiringState): Promise<Series | null> {
    await this.db(TABLE).where('id', id).update({
      airing_status: airing.airingStatus,
      next_episode_number: airing.nextEpisodeNumber,
      next_episode_at: airing.nextEpisodeAt,
    });
    return this.findById(id);
  }

  /** Backfill of the AniList banner (T37 F5); the read-back decides "no row matched", like `update`. */
  async updateBannerImage(id: number, bannerImage: string | null): Promise<Series | null> {
    await this.db(TABLE).where('id', id).update({ banner_image: bannerImage });
    return this.findById(id);
  }

  /**
   * Backfills the three AniList appearance facts (genre chips, studios, score badge) plus the
   * synopsis.
   *
   * The write is additive by design: an empty array, a `null` score or a blank synopsis is AniList
   * saying nothing — not the tracker learning that the show has no genres — so a column whose
   * incoming value is empty is left exactly as it is. That is what makes this method safe to call
   * from every metadata refresh without a comparison at the call site, and it is the same rule the
   * banner backfill follows one field over.
   */
  async updateMetadata(id: number, facts: SeriesMetadataFacts): Promise<Series | null> {
    const changes: Record<string, string | number> = {};
    if (facts.genres.length > 0) changes.genres = JSON.stringify(facts.genres);
    if (facts.studios.length > 0) changes.studios = JSON.stringify(facts.studios);
    if (facts.averageScore !== null) changes.average_score = facts.averageScore;
    if (facts.description !== undefined && facts.description !== null) {
      const description = facts.description.trim();
      if (description !== '') changes.description = description;
    }

    if (Object.keys(changes).length > 0) {
      await this.db(TABLE).where('id', id).update(changes);
    }
    return this.findById(id);
  }

  /**
   * The pt-BR synopsis pair, in one statement (T41).
   *
   * Unlike `updateMetadata` this is not additive: `{null,null}` is a real value and clears the
   * previous translation. The refresh uses it both after a successful translation and when the
   * original changed but the translator did not answer (so a stale text never outlives the synopsis
   * it was made from).
   */
  async updateDescriptionTranslation(
    id: number,
    translation: DescriptionTranslation,
  ): Promise<Series | null> {
    await this.db(TABLE).where('id', id).update({
      description_pt: translation.descriptionPt,
      description_translated_at: translation.translatedAt,
    });
    return this.findById(id);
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

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db(TABLE).where('id', id).del();
    return deleted > 0;
  }

  async count(): Promise<number> {
    return readCount(await this.db(TABLE).count({ total: '*' }));
  }
}
