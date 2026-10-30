/**
 * Indexers barrel. T3.1 fixed the port (`port.ts`), T3.2 the adapters and the registry; the
 * release parser (`parse.ts`, T3.3) and the scorer (`score.ts`) will hang off the same barrel.
 *
 * `IndexerId` used to live here; it moved to `port.ts` (where the adapter contract lives) and is
 * re-exported so existing imports keep working.
 */
export const INDEXERS_PACKAGE = '@ravileal/anime-tracker-indexers';

export type {
  IndexerAdapter,
  IndexerAdapterOptions,
  IndexerId,
  RawRelease,
  TitleQuery,
} from './port.js';
export { IndexerUnavailableError } from './port.js';

export type { FetchLike, IndexerLogger } from './http.js';
export { DEFAULT_RETRIES, DEFAULT_TIMEOUT_MS, INDEXER_USER_AGENT, fetchText } from './http.js';

export type { Feed, FeedEntry, XmlElement } from './xml.js';
export {
  MalformedXmlError,
  decodeEntities,
  localName,
  normaliseInfoHash,
  parseFeed,
  parseFeedDate,
  parseHumanSize,
  parseXml,
  toIntOrNull,
} from './xml.js';

export { NYAA_BASE_URL, NYAA_DEFAULT_CATEGORIES, NyaaIndexer, buildNyaaSearchUrl } from './nyaa.js';
export { TOKYOTOSHO_BASE_URL, TokyoToshoIndexer, buildTokyoToshoSearchUrl } from './tokyotosho.js';
export type { ImplementedIndexerId, ResearchOnlyIndexer } from './registry.js';
export { IMPLEMENTED_IDS, RESEARCH_ONLY, getIndexers } from './registry.js';
