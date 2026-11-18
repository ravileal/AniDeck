/**
 * AniList JSON → `AnimeMetadata`. Pure, `unknown`-typed: the body it receives came off the wire,
 * so every access is checked instead of trusted (`as any` is banned by the root eslint config).
 *
 * A payload that is 2xx but unreadable throws `AniListResponseError`; a `Page.media` that is
 * absent or empty yields `[]` — a genuine "no results" is not an error. `data.Media === null` is
 * AniList's "no such id" and maps to `null`.
 */
import { AniListResponseError } from './errors.js';
import { mapAnimeMetadata } from './mapper.js';
import type { AnimeMetadata, AniListMediaNode, AniListSeasonPage } from './types.js';

/** Human-readable GraphQL errors, or `[]` when the body has none. */
export function readGraphQLErrors(body: unknown): string[] {
  const errors = asRecord(body)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors
    .map((error) => {
      const record = asRecord(error);
      const message = record === null ? null : record.message;
      return typeof message === 'string' ? message : null;
    })
    .filter((message): message is string => message !== null);
}

export function parseSearchResponse(body: unknown): AnimeMetadata[] {
  const data = requireData(body);
  const page = asRecord(data.Page);
  if (page === null) {
    throw new AniListResponseError('AniList search response is missing data.Page');
  }

  const media = page.media;
  if (media === null || media === undefined) return [];
  if (!Array.isArray(media)) {
    throw new AniListResponseError('AniList search response has a non-array data.Page.media');
  }

  return media
    .filter((node) => node !== null && node !== undefined)
    .map((node) => mapAnimeMetadata(requireMediaNode(node)));
}

export function parseMediaResponse(body: unknown): AnimeMetadata | null {
  const data = requireData(body);
  if (!('Media' in data)) {
    throw new AniListResponseError('AniList by-id response is missing data.Media');
  }

  const media = data.Media;
  if (media === null) return null;
  return mapAnimeMetadata(requireMediaNode(media));
}

/**
 * T63 — one seasonal page: the same `Page.media` parsing plus the `pageInfo` the pager needs.
 *
 * `hasNextPage` is the only field the route acts on (see `AniListPageInfo`); a body that omits
 * `pageInfo` is treated as "no next page", which is the safe reading: an api that cannot prove
 * there is more must not make the screen ask again forever.
 */
export function parseSeasonPageResponse(
  body: unknown,
  requested: { page: number; perPage: number },
): AniListSeasonPage {
  const entries = parseSearchResponse(body);
  const page = asRecord(asRecord(requireData(body))?.Page);

  return {
    entries,
    pageInfo: {
      page: numberOr(requested.page, page?.pageInfo) ?? requested.page,
      perPage: requested.perPage,
      total: nullableNumber(page?.pageInfo, 'total'),
      lastPage: nullableNumber(page?.pageInfo, 'lastPage'),
      hasNextPage:
        page?.pageInfo !== null && page?.pageInfo !== undefined
          ? readHasNext(page.pageInfo)
          : false,
    },
  };
}

/** `pageInfo.hasNextPage`, absent or non-boolean meaning "no". */
function readHasNext(pageInfo: unknown): boolean {
  const record = asRecord(pageInfo);
  return record !== null && record.hasNextPage === true;
}

function numberOr(fallback: number, pageInfo: unknown): number | null {
  const value = asRecord(pageInfo)?.currentPage;
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function nullableNumber(pageInfo: unknown, key: string): number | null {
  const value = asRecord(pageInfo)?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

function requireData(body: unknown): Record<string, unknown> {
  const record = asRecord(body);
  const data = record === null ? null : asRecord(record.data);
  if (data === null) {
    throw new AniListResponseError('AniList response has no data object');
  }
  return data;
}

/** Validates the one field the rest of the mapper hangs off: a numeric `id`. */
function requireMediaNode(value: unknown): AniListMediaNode {
  const node = asRecord(value);
  const id = node === null ? undefined : node.id;
  if (node === null || typeof id !== 'number' || !Number.isFinite(id)) {
    throw new AniListResponseError('AniList response contains a media node without a numeric id');
  }
  return value as unknown as AniListMediaNode;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
