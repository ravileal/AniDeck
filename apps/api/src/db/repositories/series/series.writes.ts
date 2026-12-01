import type { Knex } from 'knex';
import {
  extractInsertedId,
  isUniqueViolation,
  nowIso,
  toBooleanFlag,
  toStringArrayJson,
} from '../../codec.js';
import { DuplicateAnilistIdError } from '../../errors.js';
import { withDefault } from '../../rows/row-values.js';
import type { AiringState } from '../../../series/series.airing.js';
import type {
  DescriptionTranslation,
  NewSeries,
  Series,
  SeriesMetadataFacts,
  SeriesUpdate,
} from '../../types.js';
import { TABLE } from './series.reads.js';

/**
 * The insert row of `create`: one place for the column names, so the statement that follows reads
 * as the single write it is. Defaults are named instead of inlined because every `??` in a
 * twenty-column literal is a branch as far as the complexity meter is concerned.
 */
const buildNewSeriesRow = (input: NewSeries, createdAt: string): Record<string, unknown> => ({
  anilist_id: input.anilistId,
  mal_id: withDefault(input.malId, null),
  title_romaji: input.titleRomaji,
  title_english: withDefault(input.titleEnglish, null),
  title_native: withDefault(input.titleNative, null),
  synonyms: toStringArrayJson(input.synonyms),
  format: input.format,
  year: withDefault(input.year, null),
  episodes_total: withDefault(input.episodesTotal, null),
  root_folder: input.rootFolder,
  monitored: toBooleanFlag(input.monitored, true),
  auto_download: toBooleanFlag(input.autoDownload, true),
  cover_image: withDefault(input.coverImage, null),
  banner_image: withDefault(input.bannerImage, null),
  genres: toStringArrayJson(input.genres),
  studios: toStringArrayJson(input.studios),
  average_score: withDefault(input.averageScore, null),
  description: withDefault(input.description, null),
  description_pt: withDefault(input.descriptionPt, null),
  description_translated_at: withDefault(input.descriptionTranslatedAt, null),
  season_index: withDefault(input.seasonIndex, 1),
  airing_status: withDefault(input.airingStatus, null),
  next_episode_number: withDefault(input.nextEpisodeNumber, null),
  next_episode_at: withDefault(input.nextEpisodeAt, null),
  created_at: createdAt,
});

/**
 * The user-editable columns of a PATCH. Only the keys the caller named are present, so an omitted
 * field never becomes a write and `{scoreProfile: null}` is the one way to clear the profile.
 */
const patchColumns = (patch: SeriesUpdate): Record<string, string | number | null> => {
  const changes: Record<string, string | number | null> = {};
  if (patch.titleRomaji !== undefined) changes.title_romaji = patch.titleRomaji;
  if (patch.rootFolder !== undefined) changes.root_folder = patch.rootFolder;
  if (patch.monitored !== undefined) changes.monitored = toBooleanFlag(patch.monitored, true);
  if (patch.autoDownload !== undefined) {
    changes.auto_download = toBooleanFlag(patch.autoDownload, true);
  }
  if (patch.seasonIndex !== undefined) changes.season_index = patch.seasonIndex;
  if (patch.scoreProfile !== undefined) {
    changes.score_profile = patch.scoreProfile === null ? null : JSON.stringify(patch.scoreProfile);
  }
  return changes;
};

/**
 * The columns one metadata refresh may write, and only when AniList actually said something.
 *
 * Additive by design: an empty array, a `null` score or a blank synopsis is AniList saying nothing —
 * not the tracker learning that the show has no genres — so a column whose incoming value is empty
 * is left exactly as it is.
 */
const metadataColumns = (facts: SeriesMetadataFacts): Record<string, string | number> => {
  const changes: Record<string, string | number> = {};
  if (facts.genres.length > 0) changes.genres = JSON.stringify(facts.genres);
  if (facts.studios.length > 0) changes.studios = JSON.stringify(facts.studios);
  if (facts.averageScore !== null) changes.average_score = facts.averageScore;
  if (facts.description !== undefined && facts.description !== null) {
    const description = facts.description.trim();
    if (description !== '') changes.description = description;
  }
  return changes;
};

/**
 * What a write needs from the read side: the row it has just changed, and the duplicate pre-check.
 *
 * An interface, not the read store, so a write depends on the two reads it actually performs and so
 * the repository can hand over its own methods — the ones the single-class version called, and the
 * ones a test spying on the repository shadows.
 */
export interface SeriesLookup {
  findById(id: number): Promise<Series | null>;
  findByAnilistId(anilistId: number): Promise<Series | null>;
}

/**
 * The write side of `series`; the read-backs go through the lookup the repository hands over, so
 * every method answers the same mapped row the read paths do.
 */
export class SeriesWrites {
  constructor(
    private readonly db: Knex,
    private readonly lookup: SeriesLookup,
  ) {}

  async create(input: NewSeries): Promise<Series> {
    const existing = await this.lookup.findByAnilistId(input.anilistId);
    if (existing) throw new DuplicateAnilistIdError(input.anilistId);

    const row = buildNewSeriesRow(input, nowIso());

    try {
      const result: unknown = await this.db(TABLE).insert(row);
      const id = extractInsertedId(result);
      const created = await this.lookup.findById(id);
      if (!created) throw new Error('series insert succeeded but the row cannot be read back');
      return created;
    } catch (error) {
      // Race between the pre-check above and the insert: the unique index is the real guard.
      if (isUniqueViolation(error)) throw new DuplicateAnilistIdError(input.anilistId);
      throw error;
    }
  }

  async update(id: number, patch: SeriesUpdate): Promise<Series | null> {
    const changes = patchColumns(patch);
    if (Object.keys(changes).length > 0) {
      await this.db(TABLE).where('id', id).update(changes);
    }
    return this.lookup.findById(id);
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
    return this.lookup.findById(id);
  }

  /** Backfill of the AniList banner (T37 F5); the read-back decides "no row matched", like `update`. */
  async updateBannerImage(id: number, bannerImage: string | null): Promise<Series | null> {
    await this.db(TABLE).where('id', id).update({ banner_image: bannerImage });
    return this.lookup.findById(id);
  }

  async updateMetadata(id: number, facts: SeriesMetadataFacts): Promise<Series | null> {
    const changes = metadataColumns(facts);
    if (Object.keys(changes).length > 0) {
      await this.db(TABLE).where('id', id).update(changes);
    }
    return this.lookup.findById(id);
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
    return this.lookup.findById(id);
  }

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db(TABLE).where('id', id).del();
    return deleted > 0;
  }
}
