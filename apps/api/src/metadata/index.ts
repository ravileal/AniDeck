/**
 * Public surface of the metadata module (task T2.1). Framework-free on purpose: the Nest provider
 * wiring is T2.2's job, the same split `db/index.ts` / `db/nest.providers.ts` uses.
 */
export {
  ANILIST_ENDPOINT,
  ANILIST_USER_AGENT,
  AniListClient,
  DEFAULT_RETRY_AFTER_CAP_MS,
  DEFAULT_RETRY_AFTER_MS,
  DEFAULT_SEARCH_LIMIT,
  DEFAULT_SEASONAL_LIMIT,
  DEFAULT_TIMEOUT_MS,
  MAX_RATE_LIMIT_WAIT_MS,
  MAX_SEARCH_LIMIT,
  MAX_SEASONAL_LIMIT,
  MEDIA_SEASONS,
  parseRetryAfter,
  seasonalPageSize,
  currentSeason,
  isMediaSeason,
} from './client.js';
export type {
  AniListClientOptions,
  AniListClientStats,
  AniListFetchLike,
  AniListHeadersLike,
  AniListLogger,
  AniListRequestInit,
  AniListResponseLike,
  CacheValue,
  MediaSeason,
  SeasonPageOptions,
} from './client.js';
export {
  DEFAULT_CACHE_MAX_ENTRIES,
  DEFAULT_CACHE_TTL_MS,
  normalizeQuery,
  TtlCache,
} from './cache.js';
export type { CacheLookup, TtlCacheOptions } from './cache.js';
export { BY_ID_QUERY, SEARCH_QUERY, SEASON_QUERY } from './documents.js';
export {
  AniListError,
  AniListRequestError,
  AniListResponseError,
  AniListUnavailableError,
} from './errors.js';
export type { AniListErrorDetails, AniListErrorKind } from './errors.js';
export { mapAnimeMetadata, mapRelations, numberOrNull, textOrNull } from './mapper.js';
export {
  parseMediaResponse,
  parseSearchResponse,
  parseSeasonPageResponse,
  readGraphQLErrors,
} from './parse.js';
export {
  DEFAULT_SEASON_CACHE_MAX_ENTRIES,
  DEFAULT_SEASON_CACHE_PATH,
  SEASON_WINDOW_TTL_MS,
  SeasonCacheStore,
  seasonCacheKey,
  seasonOrdinal,
  seasonWindowKind,
  seasonWindowTtlMs,
} from './season-cache.js';
export type {
  SeasonCacheEntry,
  SeasonCacheHit,
  SeasonCacheStoreOptions,
  SeasonWindowKind,
} from './season-cache.js';
export { SeasonListing } from './season-listing.js';
export type {
  SeasonListingOptions,
  SeasonListingSource,
  SeasonPageAnswer,
  SeasonPageRequest,
} from './season-listing.js';
export { DEFAULT_MIN_INTERVAL_MS, RequestQueue } from './rate-limit.js';
export type { RequestQueueOptions } from './rate-limit.js';
export {
  ANILIST_QUERY_TOKEN_WINDOW,
  deriveAniListQuery,
  localSeriesToMetadata,
  matchTier,
  rankSearchResults,
  scoreCandidate,
  titleAliases,
  tokenizeQuery,
} from './search-rank.js';
export type { LocalTitleSource, RankedAnime, SearchMatchTier } from './search-rank.js';
export type {
  AnimeMetadata,
  AnimeRelation,
  AniListMediaNode,
  AniListPageInfo,
  AniListSeasonPage,
} from './types.js';
