/**
 * The scoring contract, as the two rules screens read it (tasks T9.11, T11.3, T11.4, T12.3).
 *
 * Two scopes share one shape: the one global profile every series inherits (`/api/v1/scoring`) and
 * the per-series override (`/api/v1/series/:id/scoring`). A series only names the keys it changes:
 * `values` and `categories` live in the global profile, so a series patch is always a diff of
 * lists, the size/language rules and the weights.
 */

/** One configurable value of a release attribute (T11.1). */
export interface AttributeRule {
  /** Stable id used in `ParsedRelease` and in the reason strings (`subs:ptbr`). */
  id: string;
  /** PT-BR label for the screen; `id` when omitted. */
  label?: string;
  /** Title patterns (substring, glob or `/regex/`); empty means "the fallback value". */
  patterns: string[];
  /**
   * Built-in tokens a **description** criterion looks for (T14.1). Never free text: the screen only
   * offers {@link DESCRIPTION_TOKENS}, because nobody should be writing regex against release notes.
   */
  tokens?: string[];
  /** Points this value adds (or removes). */
  weight: number;
}

/** Where a criterion reads its value from (T14.1): the feed title or the torrent's own page. */
export type AttributeSource = 'title' | 'description';

/**
 * The closed vocabulary of a description criterion, as the screen offers it. The api owns the
 * regexes; this list only names them, so an unknown token is a validation error and never a rule
 * the page invented.
 */
export const DESCRIPTION_TOKENS: readonly { id: string; label: string }[] = [
  { id: 'ptbr', label: 'PT-BR' },
  { id: 'eng', label: 'Inglês' },
  { id: 'multi', label: 'Multi' },
  { id: 'raw', label: 'Raw (sem legenda)' },
  { id: 'hardsub', label: 'Hardsub (embutida)' },
  { id: 'softsub', label: 'Softsub (solta)' },
];

/** One seeder band: the counts it contains and the points a release inside it earns. */
export interface SeederTierRule {
  minSeeders: number;
  /** Highest count the band contains; absent means open-ended (`50+`). */
  maxSeeders?: number;
  weight: number;
}

/** One criterion: an ordered list of values plus the prefix its weight keys share (T12.3). */
export interface AttributeSet {
  /** Stable set id, used in `ParsedRelease.attributes` and in the reasons (`audio:jpn`). */
  id: string;
  /** PT-BR section title on the rules screens (`Legendas`, `Resolução`, …). */
  label: string;
  /** Prefix of every weight key of this set; defaults to `id`. */
  keyPrefix?: string;
  /** Where the criterion reads from; absent means `title` (T14.1). */
  source?: AttributeSource;
  /**
   * Ordered values; the first match wins and a value with no patterns (and no tokens) is the
   * fallback. A `description` criterion's matcher is its `tokens`, a `title` one's is `patterns`.
   */
  values: AttributeRule[];
}

/** The ordered criteria and the seeder tiers the scorer reads (T12.1). */
export interface ScoringValueSets {
  sets: AttributeSet[];
  seederTiers: SeederTierRule[];
}

/**
 * The pre-T12.1 shape: four named arrays. The api still mirrors them next to `sets`, and a stale
 * cached payload carries only these, so the screen normalises both through `valueSetsOf`.
 */
export interface LegacyValueSets {
  subtitles?: AttributeRule[];
  resolutions?: AttributeRule[];
  codecs?: AttributeRule[];
  sources?: AttributeRule[];
  seederTiers?: SeederTierRule[];
}

/** What a stored profile may carry: the `sets` list and/or the four historical arrays. */
export type StoredValueSets = Partial<ScoringValueSets> & LegacyValueSets;

/**
 * Every point value the scorer can add or remove. The keys are data (one per value of the active
 * sets plus the fixed signals), so the API — not a hardcoded map — names them; a value added on
 * the global screen is editable on the series screen without a code change.
 */
export type ScoringWeights = Record<string, number>;

export interface ScoringProfile {
  required: string[];
  preferred: string[];
  rejected: string[];
  aliases: string[];
  preferPtbr: boolean;
  preferredGroups: string[];
  maxSizeGb?: number;
  /**
   * Required on every API answer (T11.2). Optional in this type for the fixtures and the old
   * per-series screen that predate the value sets; the global screen always normalises it.
   */
  values?: StoredValueSets;
  /** Nyaa category ids the search may request; required on every API answer. */
  categories?: string[];
  weights: ScoringWeights;
}

export type ScoringProfilePatch = Partial<Omit<ScoringProfile, 'weights' | 'values'>> & {
  weights?: Partial<ScoringWeights>;
  values?: Partial<ScoringValueSets>;
};

export interface ScoringAttributeValue {
  value: string;
  label: string;
  count: number;
  weight: number;
  /** The weight key this row edits (`subsPtbr`, `res1440p`, `audioJpn`, …), `null` for fixed signals. */
  key: string | null;
}

export interface ScoringAttributeGroup {
  /**
   * Attribute signal. A string, not a union: the criteria are data (T12.1), so a criterion added
   * on `/scoring` gets a group the API names without a web change.
   */
  key: string;
  label: string;
  values: ScoringAttributeValue[];
}

/** Where the effective profile came from: a series override, the global row or the defaults. */
export type ScoringProfileSource = 'series' | 'global' | 'defaults';

export interface ScoringDTO {
  /** The series scope, or `null` for the one global profile. */
  seriesId: number | null;
  /** Present on every T11.2 answer; optional for pre-T11.2 fixtures. */
  source?: ScoringProfileSource;
  profile: ScoringProfile;
  defaults: ScoringProfile;
  stored: boolean;
  attributes: ScoringAttributeGroup[];
  releaseCount: number;
}

export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/**
 * One line of the rules preview (T15.2): a release the rules approve, in download order — row 0 is
 * what the automatic download would grab. There is one score per row and no verdict, because the
 * list is already the answer: whatever appears here would be downloaded.
 */
export interface ScoringPreviewRow {
  id: number;
  title: string;
  score: number;
  /** `null` when the indexer's feed carries no count; never printed as `0` (T23.1). */
  seeders: number | null;
  /** The release page (`https://nyaa.si/view/2104695`); `null` when the indexer carries no link. */
  url: string | null;
  /** A season pack/batch that covers the previewed episode. */
  isPack: boolean;
  /** Pack only: the file inside the torrent for the previewed episode; `null` otherwise. */
  file: string | null;
  reasons: string[];
}

/**
 * What the rules would download for one episode (T15.2/T15.3).
 *
 * `rows` carries approved releases only, already in download order, so the screen never ranks a
 * second time and never shows a before/after: the table *is* the decision. `episode: null` means
 * the format has no episodes (a film); `approvedCount: 0` is an answer too — the download would
 * report `no_release` — and the screen renders an empty state instead of an empty table.
 */
export interface ScoringPreviewDTO {
  /** Releases the series has stored. */
  releaseCount: number;
  /** Releases the rules approve; `0` means the automatic download has nothing to take. */
  approvedCount: number;
  /** The episode the ranking was made for, or `null` for a film. */
  episode: number | null;
  rows: ScoringPreviewRow[];
  /** Rows the candidate scored with the release page in hand (T14.1). */
  describedRows: number;
  /** Pages the preview read from the network. */
  descriptionFetches: number;
  /** Pages answered by the cache instead of the network. */
  descriptionCacheHits: number;
  /** Pages that could not be read; those rows scored on the title alone. */
  descriptionFailures: number;
  /** Wall time of the page batch. */
  descriptionElapsedMs: number;
}
