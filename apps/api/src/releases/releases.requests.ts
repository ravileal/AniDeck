import type { IndexerAdapter } from '@ravileal/anime-tracker-indexers';
import { NYAA_BROWSE_PAGE_LIMIT } from '@ravileal/anime-tracker-indexers';
import type { ReleaseSearchInput } from './releases.port.js';

/** One alias's adapter request: only the primary alias buys the browse pass (T34.3). */
export const searchRequestOf = (
  input: ReleaseSearchInput,
  title: string,
  index: number,
): Parameters<IndexerAdapter['search']>[0] => ({
  title,
  ...(index === 0 ? { browsePages: NYAA_BROWSE_PAGE_LIMIT } : {}),
  ...(input.season === undefined ? {} : { season: input.season }),
  ...(input.episode === undefined ? {} : { episode: input.episode }),
  categories: input.categories === undefined ? [] : [...input.categories],
});
