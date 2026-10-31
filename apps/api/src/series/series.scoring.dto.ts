import type {
  ReleaseVerdict,
  ScoringWeights,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';

/**
 * Response and request shapes of the per-series scoring endpoints (task T9.11).
 *
 * `ScoringDTO` answers two questions in one payload: what the scorer currently values (the complete
 * effective `profile`) and what the stored releases actually carry (`attributes`, with counts), so
 * the rules screen never has to guess a weight or a value.
 */

export interface ScoringAttributeValue {
  /** Machine value (e.g. `ptbr`, `1080p`, `50`, a release-group name). */
  value: string;
  /** PT-BR label shown in the UI. */
  label: string;
  /** Releases of this series that carry the value (0 is shown, never hidden). */
  count: number;
  /** Effective points this value is worth under the profile. */
  weight: number;
}

export interface ScoringAttributeGroup {
  key:
    | 'subs'
    | 'resolution'
    | 'codec'
    | 'source'
    | 'seeders'
    | 'trusted'
    | 'category'
    | 'size'
    | 'group';
  label: string;
  values: ScoringAttributeValue[];
}

export interface ScoringDto {
  seriesId: number;
  /** Effective profile: defaults + stored, with `weights` always complete. */
  profile: SeriesScoreProfile;
  /** What "Restaurar padrão" restores. */
  defaults: SeriesScoreProfile;
  /** `true` when the column holds a profile (a reset stores `NULL` and answers `false`). */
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
}

/** `PATCH` body: a partial profile, and `weights` may itself be partial. */
export type ScoringProfilePatch = Partial<Omit<SeriesScoreProfile, 'weights'>> & {
  weights?: Partial<ScoringWeights>;
};
