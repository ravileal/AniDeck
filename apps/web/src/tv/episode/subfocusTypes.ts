import type { EpisodeVerb } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';
import type { TvEpisodeRow } from './row';

/**
 * The shapes of the sub-focus state machine (T40 §5, T81): which verb of which row is entered, and
 * the context one captured press reads.
 *
 * They live apart from the hook so `useRowSubfocus.ts` reads as the machine itself — the state, the
 * verb resolution and the key grammar — and not as a page of type declarations.
 */

/** Which verb of which row is entered right now. */
export interface SubfocusEntry {
  key: string;
  verb: EpisodeVerb;
}

/** The entry a press is aimed at: which row, which verb, and the question in flight. */
export interface SubfocusPress {
  entry: () => SubfocusEntry | null;
  question: () => string | null;
  /** Opens the cancellation's question on `key`. */
  ask: (key: string) => void;
  /** Enters one verb of one row, dropping a question the new verb does not own. */
  enterRow: (key: string, verb: EpisodeVerb) => void;
  leave: () => void;
}

/** Everything the capture listener needs from the screen, resolved once per effect run. */
export interface SubfocusKeyContext extends SubfocusPress {
  /** The verb of the corner the press belongs to (`null` when the ring is on the still itself). */
  verb: EpisodeVerb | null;
  rows: readonly TvEpisodeRow[];
  focused: TvFocus | null;
  episodeRow: number;
  removalKey: string | null;
  noticeKey: string | null;
  rowAt: (index: number) => TvEpisodeRow | undefined;
  claim: () => void;
  onDownload: (row: TvEpisodeRow) => void;
  onCancel: (row: TvEpisodeRow) => void;
  onDelete: (row: TvEpisodeRow) => void;
  onMonitor: (row: TvEpisodeRow) => void;
  onInfo: (row: TvEpisodeRow) => void;
  onPlay: (row: TvEpisodeRow) => void;
}
