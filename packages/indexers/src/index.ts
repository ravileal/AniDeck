/**
 * Indexers barrel. T3.1 fixed the port (`port.ts`), T3.2 the adapters and the registry, T3.3 the
 * release parser (`parse.ts`), the scoring profile (`profile.ts`) and the scorer (`score.ts`).
 * T11.1 moved the attribute value sets and their points into data (`values.ts`); T12.1 made the
 * criteria themselves named sets, with one entry per set in `ParsedRelease.attributes`.
 *
 * `IndexerId` used to live here; it moved to `port.ts` (where the adapter contract lives) and is
 * re-exported so existing imports keep working.
 */
export const INDEXERS_PACKAGE = '@ravileal/anideck-indexers';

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

export {
  NYAA_BASE_URL,
  NYAA_BROWSE_PAGE_LIMIT,
  NYAA_DEFAULT_CATEGORIES,
  NyaaIndexer,
  buildNyaaMultiSubSearchTerm,
  buildNyaaSearchUrl,
  buildNyaaSeasonSearchTerm,
} from './nyaa.js';

export {
  FRANCHISE_SEASON_TERMS,
  getFranchiseKey,
  getFranchiseSeasonTerms,
  buildFranchiseSeasonSearchTerms,
} from './nyaa-season-terms.js';
export { NYAA_BROWSE_PAGE_SIZE, buildNyaaBrowseUrl, parseNyaaBrowsePage } from './nyaa-browse.js';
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
export {
  descriptionSearchText,
  descriptionSubtitleVerdict,
  detectGroup,
  detectSubs,
  hasDescriptionCriteria,
  needsDescription,
  parseRelease,
} from './parse.js';
export type { DescriptionSubtitleVerdict } from './parse.js';

export { episodesFromFileNames, withFileCoverage } from './file-coverage.js';

export type { ReleaseDescription } from './description.js';
export {
  DESCRIPTION_INDEXERS,
  DESCRIPTION_PARSER_VERSION,
  MAX_DESCRIPTION_CHARS,
  descriptionIndexerFor,
  extractFileNames,
  fetchReleaseDescription,
  htmlToText,
  innerBlock,
  parseDescriptionPage,
  parseFileSize,
  supportsDescription,
} from './description.js';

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
  AttributeSource,
  DescriptionToken,
  DescriptionTokenDefinition,
  LegacyValueSetName,
  ScoringValueSets,
  SeederTierRule,
} from './values.js';
export {
  ATTRIBUTE_KINDS,
  ATTRIBUTE_SOURCES,
  DEFAULT_SCORING_CATEGORIES,
  DEFAULT_SEEDER_TIERS,
  DEFAULT_VALUE_SETS,
  DESCRIPTION_TOKEN_DEFINITIONS,
  DESCRIPTION_TOKENS,
  attributeSetById,
  attributeSource,
  attributeWeightKey,
  compileValuePattern,
  createScoringValueSets,
  descriptionTokenMatches,
  fallbackValue,
  firstMatchingRule,
  firstMatchingSeederTier,
  isDescriptionToken,
  isFallbackRule,
  isLegacyValueSetName,
  matchAttributeSet,
  matchesAttributeRule,
  scoringWeightKeys,
  seederTierLabel,
  seederTierMatches,
  seederWeightKey,
  signalWeightKey,
} from './values.js';

export type { ReleaseContext, ReleaseVerdict, ScoredRelease } from './score.js';
export {
  compareScoredReleases,
  continuesSeason,
  isForeignSeason,
  scoreRelease,
  scoreWithContext,
} from './score.js';
export { halveWeightFor, weightFor } from './score.js';

export {
  InvalidTitlePatternError,
  compileTitlePattern,
  filterTitleAliases,
  matchesTitlePattern,
  namesSeries,
  normalizeTitle,
  titleMatchScore,
} from './title-match.js';
