import type { PlannedEpisode } from './map.types.js';

/** The shapes the placement layer exchanges with its callers (`copy.ts`). */

export type ImportMode = 'copy' | 'hardlink' | 'auto';

export interface PlaceOptions {
  readonly mode: ImportMode;
}

export type PlacementMethod = 'copy' | 'hardlink' | 'none';

export interface PlacedFile extends PlannedEpisode {
  readonly size: number;
  readonly sha256: string;
  readonly method: PlacementMethod;
}

export type ConflictReason = 'target_exists' | 'size_mismatch' | 'checksum_mismatch';

export interface ImportConflict {
  readonly path: string;
  readonly reason: ConflictReason;
}

export interface ImportResult {
  readonly placed: PlacedFile[];
  readonly skipped: PlacedFile[];
  readonly conflicts: ImportConflict[];
  readonly warnings: string[];
  /** Bytes actually written by this run; skipped files add nothing. */
  totalBytes: number;
}
