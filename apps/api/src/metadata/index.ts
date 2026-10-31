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
  DEFAULT_TIMEOUT_MS,
  MAX_RATE_LIMIT_WAIT_MS,
  MAX_SEARCH_LIMIT,
  parseRetryAfter,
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
} from './client.js';
export {
  DEFAULT_CACHE_MAX_ENTRIES,
  DEFAULT_CACHE_TTL_MS,
  normalizeQuery,
  TtlCache,
} from './cache.js';
export type { CacheLookup, TtlCacheOptions } from './cache.js';
export { BY_ID_QUERY, SEARCH_QUERY } from './documents.js';
export {
  AniListError,
  AniListRequestError,
  AniListResponseError,
  AniListUnavailableError,
} from './errors.js';
export type { AniListErrorDetails, AniListErrorKind } from './errors.js';
export { mapAnimeMetadata, mapRelations, numberOrNull, textOrNull } from './mapper.js';
export { parseMediaResponse, parseSearchResponse, readGraphQLErrors } from './parse.js';
export { DEFAULT_MIN_INTERVAL_MS, RequestQueue } from './rate-limit.js';
export type { RequestQueueOptions } from './rate-limit.js';
export type { AnimeMetadata, AnimeRelation, AniListMediaNode } from './types.js';
