import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { validateScoreProfile } from '@ravileal/anime-tracker-indexers';
import { fromBooleanFlag, parseStringArray } from '../codec.js';
import type { Series } from '../types.js';
import { withDefault } from './row-values.js';

/**
 * Row shapes are internal to the persistence layer: repositories translate them into domain types
 * at the boundary, so no caller ever sees a `snake_case` row (task T1.1 requirement).
 */

export interface SeriesRow {
  id: number;
  anilist_id: number;
  mal_id: number | null;
  title_romaji: string;
  title_english: string | null;
  title_native: string | null;
  synonyms: string;
  format: string;
  year: number | null;
  episodes_total: number | null;
  root_folder: string;
  monitored: number;
  auto_download: number;
  cover_image: string | null;
  /** AniList `bannerImage` (T37 F5); `NULL` for rows written before the column existed. */
  banner_image: string | null;
  /** JSON array of AniList genres; `'[]'` for rows written before the column existed. */
  genres: string;
  /** JSON array of studio names, main studio first; `'[]'` for older rows. */
  studios: string;
  /** AniList `averageScore` (0–100); `NULL` while AniList has no rating for the entry. */
  average_score: number | null;
  /** Normalised AniList synopsis (tags stripped, capped); `NULL` for rows written before the column. */
  description: string | null;
  /** Pt-BR synopsis (T41); `NULL` while no translation exists or the row predates the column. */
  description_pt: string | null;
  /** When the translation was produced; `NULL` exactly while `description_pt` is. */
  description_translated_at: string | null;
  season_index: number;
  score_profile: string | null;
  airing_status: string | null;
  next_episode_number: number | null;
  next_episode_at: string | null;
  created_at: string;
}

export const mapSeries = (row: SeriesRow): Series => ({
  id: row.id,
  anilistId: row.anilist_id,
  malId: row.mal_id,
  titleRomaji: row.title_romaji,
  titleEnglish: row.title_english,
  titleNative: row.title_native,
  synonyms: parseStringArray(row.synonyms),
  format: row.format,
  year: row.year,
  episodesTotal: row.episodes_total,
  rootFolder: row.root_folder,
  monitored: fromBooleanFlag(row.monitored),
  autoDownload: fromBooleanFlag(row.auto_download),
  coverImage: row.cover_image,
  bannerImage: withDefault(row.banner_image, null),
  genres: parseStringArray(row.genres),
  studios: parseStringArray(row.studios),
  averageScore: withDefault(row.average_score, null),
  description: withDefault(row.description, null),
  descriptionPt: withDefault(row.description_pt, null),
  descriptionTranslatedAt: withDefault(row.description_translated_at, null),
  seasonIndex: row.season_index,
  scoreProfile: parseScoreProfile(row.score_profile),
  airingStatus: withDefault(row.airing_status, null),
  nextEpisodeNumber: withDefault(row.next_episode_number, null),
  nextEpisodeAt: withDefault(row.next_episode_at, null),
  createdAt: row.created_at,
});

/**
 * A stored profile is only trusted after validation. Corrupt JSON or a profile written by an older
 * schema reads as `null` (the defaults still score); it never breaks a series read.
 */
const parseScoreProfile = (raw: unknown): SeriesScoreProfile | null => {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return validateScoreProfile(value);
  } catch {
    return null;
  }
};
