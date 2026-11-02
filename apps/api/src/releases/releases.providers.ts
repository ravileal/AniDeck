import type { Provider } from '@nestjs/common';
import { getIndexers } from '@ravileal/anime-tracker-indexers';
import type { IndexerAdapter, IndexerId, RawRelease } from '@ravileal/anime-tracker-indexers';
import { CONFIGURED_INDEXERS } from '../config/config.controller.js';

/**
 * Search port for the releases endpoint (task T9.1).
 *
 * The service never talks to an adapter directly: it calls this single port once per request and
 * gets one outcome per enabled indexer back. That keeps the retry/skip policy in one place and lets
 * the specs inject a fake through {@link RELEASES_SEARCH_PORT} without touching the network.
 *
 * The real implementation is single-flight: concurrent identical searches share one upstream
 * flight, so two browser tabs refreshing the same episode do not double the RSS traffic.
 */

/** DI token for the release search port (never inject an adapter class: vitest cannot emit types). */
export const RELEASES_SEARCH_PORT = Symbol('ANIME_TRACKER_RELEASES_SEARCH_PORT');

/**
 * Plan §6 / T17.1: up to three titles per indexer per search — every one of them is asked and the
 * answers are merged, because an alias that answers does not mean the other aliases are silent.
 */
export const MAX_ALIAS_QUERIES = 3;

export interface ReleaseSearchInput {
  /** Aliases in search order (`titleRomaji`, `titleEnglish`, synonyms). */
  readonly aliases: readonly string[];
  /** Nyaa category ids from the effective profile; an empty list keeps each adapter's default. */
  readonly categories?: readonly string[];
  readonly season?: number;
  readonly episode?: number;
}

/**
 * What one indexer answered. `error` distinguishes "the feed answered with nothing" (`null` plus an
 * empty list) from "the network died" — the service turns an all-error batch into a 502.
 */
export interface ReleaseSearchOutcome {
  readonly indexer: IndexerId;
  readonly releases: readonly RawRelease[];
  readonly error: Error | null;
}

export interface ReleaseSearchPort {
  search(input: ReleaseSearchInput): Promise<ReleaseSearchOutcome[]>;
}

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/**
 * Identity of one release inside an indexer's merged answer. The infoHash (case-insensitive) is the
 * strong key when the feed exposes one; the guid is always kept, because two aliases can name the
 * same torrent through a re-published feed entry (same guid, no/other hash) or the other way round.
 */
const releaseKeys = (release: RawRelease): string[] => {
  const keys = [`guid:${release.guid}`];
  const infoHash = release.infoHash?.trim().toLowerCase();
  if (infoHash !== undefined && infoHash !== '') keys.push(`hash:${infoHash}`);
  return keys;
};

/** Merge alias answers into one list, keeping the first occurrence and the discovery order. */
const mergeReleases = (collected: readonly RawRelease[]): RawRelease[] => {
  const seen = new Set<string>();
  const merged: RawRelease[] = [];
  for (const release of collected) {
    const keys = releaseKeys(release);
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    merged.push(release);
  }
  return merged;
};

const searchIndexer = async (
  adapter: IndexerAdapter,
  input: ReleaseSearchInput,
): Promise<ReleaseSearchOutcome> => {
  const titles = input.aliases
    .map((alias) => alias.trim())
    .filter((alias) => alias !== '')
    .slice(0, MAX_ALIAS_QUERIES);

  if (titles.length === 0) return { indexer: adapter.id, releases: [], error: null };

  const collected: RawRelease[] = [];
  let firstError: Error | null = null;

  // Every alias is asked, in order: one alias naming the show is not proof the others are silent.
  for (const title of titles) {
    try {
      const releases = await adapter.search({
        title,
        ...(input.season === undefined ? {} : { season: input.season }),
        ...(input.episode === undefined ? {} : { episode: input.episode }),
        categories: input.categories === undefined ? [] : [...input.categories],
      });
      collected.push(...releases);
    } catch (error) {
      // One dead alias is not a dead indexer: keep asking and report the error only if all fail.
      firstError ??= toError(error);
    }
  }

  const releases = mergeReleases(collected);
  if (releases.length > 0) return { indexer: adapter.id, releases, error: null };
  return { indexer: adapter.id, releases: [], error: firstError };
};

/** Build the port over the configured adapters (every implemented indexer by default). */
export const createReleaseSearchPort = (
  adapters: readonly IndexerAdapter[] = getIndexers(CONFIGURED_INDEXERS),
): ReleaseSearchPort => {
  const inFlight = new Map<string, Promise<ReleaseSearchOutcome[]>>();

  return {
    search(input: ReleaseSearchInput): Promise<ReleaseSearchOutcome[]> {
      const key = JSON.stringify([
        input.aliases.map((alias) => alias.trim()),
        input.categories ?? [],
        input.season ?? null,
        input.episode ?? null,
      ]);

      const existing = inFlight.get(key);
      if (existing !== undefined) return existing;

      const flight = Promise.all(adapters.map((adapter) => searchIndexer(adapter, input))).finally(
        () => {
          inFlight.delete(key);
        },
      );
      inFlight.set(key, flight);
      return flight;
    },
  };
};

/** Nest provider for the real port: adapters are built once per process. */
export const releaseSearchProvider: Provider = {
  provide: RELEASES_SEARCH_PORT,
  useFactory: (): ReleaseSearchPort => createReleaseSearchPort(),
};
