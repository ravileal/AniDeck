/**
 * The value shapes the scorer returns and the request shape it reads, shared by the core, the
 * additive table and the continuity wrapper.
 *
 * This module is the leaf of the score subsystem: it imports nothing, so `base.ts` (which returns a
 * `ScoredRelease`), `tally.ts` (which builds one) and `context.ts` (which rescues one) can all name
 * these types without importing each other back.
 */

export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/** What the API persists in `releases` and returns in `ReleaseDTO`. */
export interface ScoredRelease {
  readonly score: number;
  readonly verdict: ReleaseVerdict;
  readonly rejectedReason: string | null;
  readonly reasons: string[];
}

/** The season/episode the user asked for; the release that names it must win (T9.6). */
export interface ReleaseContext {
  readonly season?: number;
  readonly episode?: number;
  /**
   * The tracked `series.episodes_total`. Context for `continuesSeason`, never a signal: it must
   * not appear in the weight table, in `reasons` or in the score (T18.3).
   */
  readonly episodesTotal?: number;
}
