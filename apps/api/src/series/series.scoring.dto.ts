import type {
  ReleaseVerdict,
  ScoringValueSets,
  ScoringWeights,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';

/**
 * Response and request shapes of the scoring endpoints (task T9.11, one global profile in T11.2).
 *
 * `ScoringDTO` answers three questions in one payload: which layer the numbers came from
 * (`source`), what the scorer currently values (the complete effective `profile`) and what the
 * stored releases actually carry (`attributes`, with counts), so the rules screen never has to
 * guess a weight or a value.
 */

/** Where the effective profile came from (T11.2 inheritance order). */
export type ScoringProfileSource = 'series' | 'global' | 'defaults';

export interface ScoringAttributeValue {
  /** Machine value (e.g. `ptbr`, `1080p`, `50`, a release-group name). */
  value: string;
  /** PT-BR label shown in the UI. */
  label: string;
  /** Releases that carry the value (0 is shown, never hidden). */
  count: number;
  /** Effective points this value is worth under the profile. */
  weight: number;
  /**
   * The weight key the screen edits (`subsPtbr`, `res1080p`, …), or `null` for a value that is
   * not a configurable key (`trusted`, `category`, `size`, `group`).
   */
  key: string | null;
}

export interface ScoringAttributeGroup {
  /** Attribute signal; a string because the value sets are data now. */
  key: string;
  label: string;
  values: ScoringAttributeValue[];
}

export interface ScoringDto {
  /** The series scope, or `null` for the one global profile. */
  seriesId: number | null;
  /** The layer the effective numbers came from: a series override, the global row, the defaults. */
  source: ScoringProfileSource;
  /** Effective profile: series patch over global over defaults, with `weights` always complete. */
  profile: SeriesScoreProfile;
  /** What "Restaurar padrão" restores. */
  defaults: SeriesScoreProfile;
  /** `true` when a row is stored at this scope (the series column or the global settings row). */
  stored: boolean;
  attributes: ScoringAttributeGroup[];
  /** Stored release rows the counts were computed from. */
  releaseCount: number;
}

export interface ScoringPreviewRow {
  id: number;
  title: string;
  oldScore: number;
  newScore: number;
  oldVerdict: ReleaseVerdict;
  newVerdict: ReleaseVerdict;
  reasons: string[];
}

export interface ScoringPreviewDto {
  releaseCount: number;
  /** Rows whose score differs between the stored profile and the candidate. */
  changedScore: number;
  /** Rows whose verdict differs between the stored profile and the candidate. */
  changedVerdict: number;
  /** At most 20 rows, ordered by the candidate's ranking. */
  rows: ScoringPreviewRow[];
  /** Rows the candidate scored with the release page in hand (T14.1). */
  describedRows: number;
  /** Pages read from the network for this preview (0 when no criterion needs them). */
  descriptionFetches: number;
  /** Pages answered by the cache instead of the network. */
  descriptionCacheHits: number;
  /** Pages that could not be read; those rows score on the title alone. */
  descriptionFailures: number;
  /** Wall time of the page batch, so the screen can show what the level-2 pass costs. */
  descriptionElapsedMs: number;
}

/** `PATCH` body: a partial profile; `weights` and `values` may themselves be partial. */
export type ScoringProfilePatch = Partial<Omit<SeriesScoreProfile, 'weights' | 'values'>> & {
  weights?: Partial<ScoringWeights>;
  values?: Partial<ScoringValueSets>;
};
