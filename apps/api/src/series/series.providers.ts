import type { Provider } from '@nestjs/common';
import { AniListClient } from '../metadata/index.js';
import type {
  AnimeMetadata,
  AniListSeasonPage,
  MediaSeason,
  SeasonPageOptions,
} from '../metadata/index.js';

/**
 * AniList provider wiring for the tracking module (task T2.2).
 *
 * T2.1 deliberately kept `AniListClient` Nest-free, so this is the only place that knows the DI
 * token. Tests override `ANILIST_CLIENT` with a fixture-backed stub; the service only ever sees
 * the `AniListPort` surface below.
 */

/** DI token for the AniList client (never inject the class type: vitest cannot emit metadata). */
export const ANILIST_CLIENT = Symbol('ANIME_TRACKER_ANILIST_CLIENT');

/** The subset of the T2.1 client the series endpoints use. */
export interface AniListPort {
  getById(id: number): Promise<AnimeMetadata | null>;
  /** T42: the query is derived inside the client; callers send what the user typed. */
  search(query: string, limit?: number): Promise<AnimeMetadata[]>;
  /** T42: one `POPULARITY_DESC` page of a cour. */
  season(season: MediaSeason, year: number, limit?: number): Promise<AnimeMetadata[]>;
  /**
   * T63: the same page plus `pageInfo` (`hasNextPage`, the real `total`), which is what the season
   * route needs to say "there is more" without guessing. Optional only because doubles written
   * before T63 implement the port without it; the real client always has it.
   */
  seasonPage?(
    season: MediaSeason,
    year: number,
    options?: SeasonPageOptions,
  ): Promise<AniListSeasonPage>;
}

/** Real client provider: one instance per process, with its own 30 min cache and pacer. */
export const aniListClientProvider: Provider = {
  provide: ANILIST_CLIENT,
  useFactory: (): AniListPort => new AniListClient(),
};
