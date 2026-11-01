/**
 * Indexers barrel. T3.1 fixed the port (`port.ts`), T3.2 the adapters and the registry, T3.3 the
 * release parser (`parse.ts`), the scoring profile (`profile.ts`) and the scorer (`score.ts`).
 * T11.1 moved the attribute value sets and their points into data (`values.ts`); T12.1 made the
 * criteria themselves named sets, with one entry per set in `ParsedRelease.attributes`.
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

export type {
  AudioTrack,
  ParsedRelease,
  ReleaseSource,
  SubtitleVerdict,
  VideoCodec,
  VideoResolution,
} from './parse.js';
export { detectGroup, detectSubs, parseRelease } from './parse.js';

export type { ScoreProfile, ScoringWeights, SeriesScoreProfile } from './profile.js';
export {
  DEFAULT_SCORE_PROFILE,
  DEFAULT_SCORING_WEIGHTS,
  FIXED_WEIGHT_KEYS,
  ScoreProfileValidationError,
  mergeScoreProfile,
  mergeScoringWeights,
  validateScoreProfile,
} from './profile.js';

export type {
  AttributeKind,
  AttributeRule,
  AttributeSet,
  LegacyValueSetName,
  ScoringValueSets,
  SeederTierRule,
} from './values.js';
export {
  ATTRIBUTE_KINDS,
  DEFAULT_SCORING_CATEGORIES,
  DEFAULT_SEEDER_TIERS,
  DEFAULT_VALUE_SETS,
  attributeSetById,
  attributeWeightKey,
  compileValuePattern,
  createScoringValueSets,
  fallbackValue,
  firstMatchingRule,
  firstMatchingSeederTier,
  isLegacyValueSetName,
  matchesAttributeRule,
  scoringWeightKeys,
  seederTierLabel,
  seederTierMatches,
  seederWeightKey,
  signalWeightKey,
} from './values.js';

export type { ReleaseContext, ReleaseVerdict, ScoredRelease } from './score.js';
export { compareScoredReleases, scoreRelease } from './score.js';

export {
  InvalidTitlePatternError,
  compileTitlePattern,
  filterTitleAliases,
  matchesTitlePattern,
  normalizeTitle,
  titleMatchScore,
} from './title-match.js';
