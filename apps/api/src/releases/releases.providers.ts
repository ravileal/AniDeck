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

/** Plan §6: one title per indexer, then at most two alias retries when the feed comes back empty. */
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

const searchIndexer = async (
  adapter: IndexerAdapter,
  input: ReleaseSearchInput,
): Promise<ReleaseSearchOutcome> => {
  const titles = input.aliases
    .map((alias) => alias.trim())
    .filter((alias) => alias !== '')
    .slice(0, MAX_ALIAS_QUERIES);

  if (titles.length === 0) return { indexer: adapter.id, releases: [], error: null };

  for (const title of titles) {
    try {
      const releases = await adapter.search({
        title,
        ...(input.season === undefined ? {} : { season: input.season }),
        ...(input.episode === undefined ? {} : { episode: input.episode }),
        categories: input.categories === undefined ? [] : [...input.categories],
      });
      // A genuine empty feed is the signal to try the next alias; a non-empty one ends the search.
      if (releases.length > 0) return { indexer: adapter.id, releases, error: null };
    } catch (error) {
      return { indexer: adapter.id, releases: [], error: toError(error) };
    }
  }

  return { indexer: adapter.id, releases: [], error: null };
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
