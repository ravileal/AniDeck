/**
 * Scoring value sets as data (T11.1), a set per criterion (T12.1).
 *
 * The parser used to derive the four release attributes from module regexes and the scorer turned
 * each result into points through static key maps, so a new codec, resolution, subtitle token or
 * seeder threshold needed a code change. T11.1 made the **values** data; T12.1 makes the **list of
 * criteria** data too: a criterion is one {@link AttributeSet} in `ScoringValueSets.sets`, so
 * "áudio", "container" or "grupo" is a form entry instead of a deploy.
 *
 * A pattern is matched against the **raw feed title** — never the normalised title
 * `title-match.ts` builds, which drops bracketed blocks; `[CR]` and `[Raw]` only exist before
 * folding:
 *
 * - `/body/flags` → a JavaScript regex over the raw title, `i` added when absent;
 * - a term containing `*` or `?` → an anchored, case-insensitive glob over the raw title;
 * - anything else → a case-insensitive substring of the raw title.
 *
 * First match wins in every set, so the order is behaviour.
 *
 * **The fallback rule, stated once:** a set's fallback is its **last value, when that value has no
 * patterns**. `firstMatchingRule` returns it only after every patterned value failed, and
 * `validateScoreProfile` rejects a patternless value that is not last. A set whose last value is
 * patterned simply has no fallback, so a title that matches nothing yields `null` for that set.
 */

// The vocabulary is data plus the operations over it, one module per responsibility: the shapes
// (`types`), the description token catalog, the rule/pattern matcher over a raw title, the set
// container with its legacy aliases, the seeder bands, the weight keys, and the shipped defaults.
// This module is the package's public surface for all of them and holds no code of its own.

export * from './values/types.js';
export * from './values/description-tokens.js';
export * from './values/pattern.js';
export * from './values/sets.js';
export * from './values/seeder.js';
export * from './values/keys.js';
export * from './values/defaults.js';
