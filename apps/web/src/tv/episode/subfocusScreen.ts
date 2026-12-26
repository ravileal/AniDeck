import type { TvFocus } from '../useTvFocus';
import type { TvEpisodeRow } from './row';

/**
 * The one visibility rule for sub-focus readers (spec 76 P1/P2): only the focused episode of the
 * ring owns a sub-focus. A pointer may leave another row armed/confirming, but keyboard, Back and
 * the bar hand-over must not see it.
 */
export function visibleSubfocus<T extends { key: string }>(
  entry: T | null,
  fields: Pick<SubfocusScreenFields, 'focused' | 'episodeRow' | 'rowAt'>,
): T | null {
  if (entry === null || fields.focused === null || fields.focused.row !== fields.episodeRow) {
    return null;
  }
  const row = fields.rowAt(fields.focused.index);
  return row !== undefined && entry.key === row.key ? entry : null;
}

/**
 * What both the sub-focus machine (`useRowSubfocus`) and its captured press (`SubfocusKeyContext`)
 * read from the screen (T40 §5, T81). Kept once so the two shapes cannot drift.
 */
export interface SubfocusScreenFields {
  /** Every row of the season, in display order. */
  rows: readonly TvEpisodeRow[];
  /** The stop the ring is on, or `null` before the season lands. */
  focused: TvFocus | null;
  /** The index of the season's row in the screen's stop map (the corners live on that row). */
  episodeRow: number;
  /** The row the removal owns, and the row whose notice is up (T70), if any. */
  removalKey: string | null;
  noticeKey: string | null;
  /** The row of the season at a stop index — the ring's own reading of `focused`. */
  rowAt: (index: number) => TvEpisodeRow | undefined;
  /** The viewer is steering: the ring stops following the screen's "on deck" episode. */
  claim: () => void;
  /** Drops the armed trash of a hidden row when a keyboard press abandons it. */
  disarmDelete?: () => void;
  /** The writes a press runs: the download corner, the cancel corner, the trash, the monitor toggle. */
  onDownload: (row: TvEpisodeRow) => void;
  onCancel: (row: TvEpisodeRow) => void;
  onDelete: (row: TvEpisodeRow) => void;
  onMonitor: (row: TvEpisodeRow) => void;
  /** The failure's info corner: the only way to the dialog from the row itself. */
  onInfo: (row: TvEpisodeRow) => void;
  /** The explicit play corner (downloaded rows): same as card play. */
  onPlay: (row: TvEpisodeRow) => void;
}
