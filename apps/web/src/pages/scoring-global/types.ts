import type {
  AttributeRule,
  AttributeSet,
  ScoringProfile,
  ScoringValueSets,
} from '../../api/scoring';

/** A profile being edited: the stored lists normalised into the shape the form mutates. */
export interface FormProfile extends ScoringProfile {
  values: ScoringValueSets;
  categories: string[];
}

/** Where a rule reads its data from: the one thing that decides which editor it gets. */
export type RuleSource = 'title' | 'description' | 'seeders';

/** One editable value row, already resolved against the profile and the last saved answer. */
export interface ValueRowModel {
  rule: AttributeRule;
  index: number;
  weight: number;
  /** A set with one value keeps it, and the reserved `unknown` value is never removable. */
  removable: boolean;
}

/** One seeder band row, already resolved against the profile and the last saved answer. */
export interface SeederRowModel {
  minSeeders: number;
  maxSeeders: number | undefined;
  weight: number;
}

/** A criterion with its rows resolved: what `ValueSetCard` paints. */
export interface ValueSetModel {
  set: AttributeSet;
  rows: ValueRowModel[];
}
