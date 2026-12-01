/**
 * Constants, wire types and pure helpers shared by the AniList client and its transport.
 *
 * This module owns no state and imports nothing from `client.ts`, so the client can stay a thin
 * cache + public API over `AniListTransport` without a circular edge.
 */
import type { AnimeMetadata } from './types.js';

export const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
export const ANILIST_USER_AGENT = 'anime-tracker/0.1';
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_RETRY_AFTER_CAP_MS = 5_000;
export const DEFAULT_RETRY_AFTER_MS = 1_000;
export const DEFAULT_SEARCH_LIMIT = 10;
/** AniList's own `perPage` ceiling. */
export const MAX_SEARCH_LIMIT = 50;
/**
 * T42: the seasonal column asks for 20 entries. T63 raises the route's own ceiling to AniList's
 * `perPage` maximum: a cour holds more than 30 entries (117 for FALL 2026), and a ceiling below the
 * source is a silent cut — the screen asks for 50 and walks the pages.
 */
export const DEFAULT_SEASONAL_LIMIT = 20;
export const MAX_SEASONAL_LIMIT = 50;

/** AniList `MediaSeason` values, in calendar order. */
export const MEDIA_SEASONS = ['WINTER', 'SPRING', 'SUMMER', 'FALL'] as const;
export type MediaSeason = (typeof MEDIA_SEASONS)[number];

/** `true` for a season AniList accepts; case-insensitive so `winter` is a valid query value. */
export const isMediaSeason = (value: string): value is MediaSeason =>
  (MEDIA_SEASONS as readonly string[]).includes(value.trim().toUpperCase());

/**
 * The cour a date falls in: Dec–Feb WINTER, Mar–May SPRING, Jun–Aug SUMMER, Sep–Nov FALL.
 *
 * This is the default of `GET /metadata/season` when the caller names neither argument, and the
 * browser uses the same rule for the side column's initial request. AniList's own season boundaries
 * are the calendar quarters, so the month is the whole decision.
 */
export function currentSeason(now: Date = new Date()): { season: MediaSeason; year: number } {
  const month = now.getMonth();
  const season = MEDIA_SEASONS[Math.floor(month / 3)] ?? 'WINTER';
  return { season, year: now.getFullYear() };
}
/** Hard cap on a wait derived from `X-RateLimit-Reset`, so a bogus header cannot stall the api. */
export const MAX_RATE_LIMIT_WAIT_MS = 60_000;

/** Structural subset of `Response`; the tests hand back plain objects. */
export interface AniListHeadersLike {
  get(name: string): string | null;
}

export interface AniListResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly headers?: AniListHeadersLike | null;
  text(): Promise<string>;
}

export interface AniListRequestInit {
  readonly method: 'POST';
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal: AbortSignal;
}

export type AniListFetchLike = (
  url: string,
  init: AniListRequestInit,
) => Promise<AniListResponseLike>;

export interface AniListLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
}

export interface AniListClientStats {
  /** HTTP attempts actually made, retries included. */
  readonly requests: number;
  /** 429 retries performed. */
  readonly retries: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly lastStatus: number | null;
  /** Bytes of the last response body (the probe prints this). */
  readonly lastBytes: number | null;
}

/** What the cache stores: a search page, one media, or a `null` "id not found" answer. */
export type CacheValue = AnimeMetadata | AnimeMetadata[] | null;

/** T63 — what one seasonal page request asks for. */
export interface SeasonPageOptions {
  /** AniList `perPage`, clamped to 1..`MAX_SEASONAL_LIMIT`. Defaults to `DEFAULT_SEASONAL_LIMIT`. */
  perPage?: number;
  /** 1-based AniList page. Defaults to 1; a smaller/absurd value is clamped instead of failing. */
  page?: number;
}

/** Default HTTP transport, so a test can inject its own. */
export const defaultFetch: AniListFetchLike = (url, init) => globalThis.fetch(url, init);

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const clampLimit = (limit: number): number => {
  if (!Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_SEARCH_LIMIT);
};

/**
 * An effective `perPage`: a non-numeric/absurd value falls back to the default and anything past
 * AniList's ceiling is clamped, so no caller can ask a cour for more than the source can answer in
 * one page (or for zero entries by sending `limit=0`).
 *
 * Exported because the season cache keys on the *effective* page size: `season-listing.ts` has to
 * produce the same number the client will actually send, or a hit would be stored under a key no
 * later request asks for.
 */
export function seasonalPageSize(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_SEASONAL_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_SEASONAL_LIMIT);
}

/** AniList pages are 1-based and reject `page: 0`; a caller that sends nonsense gets page 1. */
export const clampSeasonalPage = (page: number): number => {
  if (!Number.isFinite(page)) return 1;
  return Math.max(Math.trunc(page), 1);
};

/**
 * `Retry-After` per RFC 9110: delta-seconds or an HTTP date. Missing/unparseable values fall back
 * to 1 s (AniList always sends seconds in practice, but a proxy may rewrite the header).
 */
export function parseRetryAfter(
  headers: AniListHeadersLike | null | undefined,
  nowMs: number,
): number {
  const raw = headers?.get('retry-after')?.trim() ?? '';
  if (raw === '') return DEFAULT_RETRY_AFTER_MS;

  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));

  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - nowMs);

  return DEFAULT_RETRY_AFTER_MS;
}

export function parseInteger(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
