import type {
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

/**
 * One row of the rules preview (T15.2): the release the candidate rules approve, priced with the
 * episode in context, and openable — the preview is the download's own ranking, not a second one.
 */
export interface ScoringPreviewRow {
  id: number;
  title: string;
  /** The candidate profile's score, season/episode in context. */
  score: number;
  /** `null` when the indexer's feed carries no count; never printed as `0` (T23.1). */
  seeders: number | null;
  /** The release page (nyaa `/view/<id>`, i.e. `releases.guid`); `null` when the feed sent none. */
  url: string | null;
  isPack: boolean;
  /** Pack/batch rows only: the file inside the torrent that corresponds to `episode`. */
  file: string | null;
  reasons: string[];
}

/**
 * The preview of one download decision (T15.2).
 *
 * `rows` is exactly what `POST /series/:id/download-all`, the add-time download and the airing scan
 * would try for `episode`, in their own order: `rows[0]` is the release the grab takes. Rejected and
 * `unsure` rows never reach the payload, and there is no context-free second table.
 */
export interface ScoringPreviewDto {
  /** Stored rows re-scored. */
  releaseCount: number;
  /** Rows the scorer approved for this episode (the source of `rows`, before the 20 cap). */
  approvedCount: number;
  /** The episode the ranking answered; `null` for a format with no episodes (a film). */
  episode: number | null;
  /** Approved rows only, in the order the download would try them, capped at 20. */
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
