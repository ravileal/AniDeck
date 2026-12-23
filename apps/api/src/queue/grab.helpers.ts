/**
 * Pure helpers of the grab (T4.2, T19.3, T28.3): validation of the request body, the in-place
 * destination, the episode narrowing rule and the queue payload's small derivations.
 *
 * Kept apart from `GrabService` so the service stays orchestration and every rule here is a plain
 * function a spec can call directly.
 */
import { BadRequestException } from '@nestjs/common';
import path from 'node:path';
import type { AppConfig } from '../config/config.js';
import type { ParsedReleaseData, Release } from '../db/types.js';
import { sanitizeSegment } from '../importer/naming.js';
import type { CreateGrabDto } from './dto/grab.dto.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';

export interface GrabOutcome {
  item: QueueItemDto;
  /** `true` for a fresh grab (202), `false` when an active row already existed (200). */
  created: boolean;
}

/**
 * Watchdog chain fields of a replacement row (T28.3). Deliberately a second argument instead of
 * widening `CreateGrabDto`: the HTTP body never sets a chain, only `TorrentSwapService` does.
 */
export interface GrabChainOptions {
  /** Root download id of the chain. */
  chainId: string;
  /** Position of the new row in the chain (previous row's `swapIndex` + 1). */
  swapIndex: number;
  /** Verdict that caused the replacement (`no_peers` | `idle` | `missing` | coverage reason). */
  swapReason: string;
  /**
   * When set, `rejectEpisodeAlreadyActive` will skip the row with this id when checking for
   * active episodes. Used by the coverage fallback so the replacement grab is not refused by
   * the row being replaced (which is still active during the swap).
   */
  excludeDownloadId?: string;
}

/**
 * `last_error` written when a hub publish does not produce an event id. Shared with T4.3: the
 * retry endpoint reads it and republishes `download.queued` for the same row.
 */
export const HUB_UNAVAILABLE = 'hub_unavailable';

/**
 * Idempotency key of `episode.grabbed`. The hub deduplicates keys **globally**, not per topic (the
 * real sandbox answers 200 with the `download.queued` event id when both use `download_id`), so the
 * grab event needs its own derived key to exist at all while staying independently idempotent.
 */
export const grabbedIdempotencyKey = (downloadId: string): string => `${downloadId}:grabbed`;

/**
 * In-place destination of a torrent (`ANIME_INPLACE=1`): the series folder inside `LIBRARY_PATH`,
 * built with the same sanitiser the target-path builder uses, so the downloader writes exactly
 * where the importer will look. `undefined` keeps the client's configured download dir.
 */
export const inPlaceDirectory = (config: AppConfig, seriesTitle: string): string | undefined => {
  if (!config.inPlace) return undefined;
  const series = sanitizeSegment(seriesTitle) || 'Unknown Series';
  return path.join(config.libraryPath, series);
};

/**
 * `true` when the row asks for fewer episodes than the release names (T19.3): the row's list is the
 * caller's intent, `parsed.episodes` is the title's coverage, and a season grab leaves the two equal.
 */
export const narrowsToEpisodes = (
  episodes: readonly number[],
  parsed: ParsedReleaseData,
): boolean => {
  if (episodes.length === 0) return false;
  const named = parsedEpisodes(parsed);
  return episodes.length !== named.length || episodes.some((n) => !named.includes(n));
};

export const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

export const requirePositiveInteger = (name: string, value: unknown): number => {
  if (!isPositiveInteger(value))
    throw new BadRequestException(`${name} must be a positive integer`);
  return value;
};

export const optionalPositiveInteger = (name: string, value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  return requirePositiveInteger(name, value);
};

export const optionalEpisodes = (value: unknown): number[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || !value.every(isPositiveInteger)) {
    throw new BadRequestException('episodes must be a non-empty array of positive integers');
  }
  return [...value];
};

export const parsedSeason = (parsed: ParsedReleaseData): number | null => {
  const season = parsed.season;
  return isPositiveInteger(season) ? season : null;
};

export const parsedEpisodes = (parsed: ParsedReleaseData): number[] => {
  const episodes = parsed.episodes;
  return Array.isArray(episodes) ? episodes.filter(isPositiveInteger) : [];
};

/** Ascending, de-duplicated episode list (`setEpisodes` persists the same shape). */
export const sortedUnique = (episodes: readonly number[]): number[] =>
  [...new Set(episodes.filter(isPositiveInteger))].sort((left, right) => left - right);

/** The validated inputs of one grab, in the order the body names them. */
export const parseGrabInput = (
  input: CreateGrabDto,
): {
  releaseId: number;
  seasonOverride: number | undefined;
  episodesOverride: number[] | undefined;
} => ({
  releaseId: requirePositiveInteger('releaseId', input?.releaseId),
  seasonOverride: optionalPositiveInteger('season', input?.season),
  episodesOverride: optionalEpisodes(input?.episodes),
});

/** The row `queue.create` receives, with the chain fields and the download handles resolved. */
export const buildCreateInput = (
  release: Release,
  season: number,
  episodes: number[],
  chain?: GrabChainOptions,
) => ({
  seriesId: release.seriesId,
  releaseId: release.id,
  season,
  episodes,
  magnet: release.infoHash === null ? null : `magnet:?xt=urn:btih:${release.infoHash}`,
  // Without an infohash the feed's guid is the only download handle the executor can use.
  torrentUrl: release.infoHash === null ? release.guid : null,
  infoHash: release.infoHash,
  chainId: chain?.chainId ?? null,
  swapIndex: chain?.swapIndex ?? 0,
  swapReason: chain?.swapReason ?? null,
});

export const qualityOf = (parsed: ParsedReleaseData): string | null => {
  const resolution = parsed.resolution;
  return typeof resolution === 'string' && resolution !== '' ? resolution : null;
};

export const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
