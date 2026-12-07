import type { EpisodeCardAction } from '../actions';
import type { EpisodeDisplay } from '../display';
import type { EpisodeCardState } from '../state';
/**
 * The contract of the episode card, kept apart from the two skins that honour it.
 *
 * Both skins paint one `EpisodeCardState` and the verbs `actionsFor(state)` grants; the media-item skin
 * additionally paints one `EpisodeDisplay` (`display.ts`), which already carries the words. These
 * types live here so `EpisodeCard.tsx` can re-export them without either skin importing the
 * dispatcher that mounts it.
 */

export type EpisodeCardHandlers = Partial<Record<EpisodeCardAction, () => void>>;
/** The ring's markers: where the focus is, and what the last press is doing. */
export interface EpisodeCardFocus {
  /** The ring is standing on this row. */
  focused?: boolean;
  /** The corner the ring is standing on inside this row (T81), already resolved by the screen. */
  subfocus?: 'play' | 'download' | 'cancel' | 'delete' | 'info' | 'monitor' | null;
  /** The first press asked for the deletion: the trash is the question, and its glyph is a check. */
  armed?: boolean;
  /** The cancellation asks first: the row prints the question instead of its own sentence. */
  confirming?: boolean;
  /** The row is being removed / owned by the removal window; keep removal state dominant. */
  removing?: boolean;
  /** What the screen is doing to this row right now (its own spinner and tone). */
  pending?: 'none' | 'queuing' | 'waiting' | 'error';
  /** The verb that produced the wait, so each control paints only its own action (T87). */
  pendingAction?: 'watch' | 'download' | 'cancel' | 'monitor' | null;
}

export interface EpisodeCardProps {
  state: EpisodeCardState;
  /** The visible name of the episode, e.g. `S04E01 · O primeiro dia` — reused by every aria label. */
  title?: string;
  handlers?: EpisodeCardHandlers;
  /** Fill of the visual ring, 0–100; `null` when there is nothing to wait on. Painting only. */
  ringPercent?: number | null;
  /** When set, the card paints the TV media item instead of the generic block. */
  display?: EpisodeDisplay;
  /** The series name, for the trash's own sentence (`Excluir o arquivo de S04E02 · … · Tokyo`). */
  seriesTitle?: string;
  /** The ring's markers; absent means "nothing is focused and nothing is pending". */
  focus?: EpisodeCardFocus;
  onPointerDown?: () => void;
  onClick?: () => void;
}
