import type { EpisodeCardAction } from '../../../actions';
import { UNVERIFIED_TAG } from '../../../copy';
import { INICIANDO_DOWNLOAD_COPY, type EpisodeStatusTag } from '../../../statusTag';
import type { EpisodeActionStateName } from '../../service/state';

/**
 * The fixed table of the double-button card: one entry per flattened action state, granting (or
 * refusing) each slot as data. This is the media-item skin's source of permission from T2 on; the
 * evaluator in `service/evaluator.ts` is the only reader allowed to turn an entry into a press.
 *
 * Modes are the plan's vocabulary: `liberado` (pressable), `bloqueado` (painted, refuses),
 * `visual` (painted, never a press), `ausente` (not painted). Phases are the slot's own life:
 * `idle`, `armed` (the second press of a two-press verb is showing), `pending` (the press already
 * landed and the screen is waiting — a pending slot never validates again).
 *
 * Two entries need their exception spelled out:
 * - `removing`: the secondary is the removal marker, not a verb — `action: null`, mode `liberado`
 *   only because the marker paints as a live-looking corner, phase `pending` so the evaluator
 *   refuses it on both counts (no action, and a phase that never validates).
 * - `watch-pending`: the secondary inherits the origin row's corner visually (the row is mid-watch,
 *   its corner stays painted but inert), so it carries no action of its own — `action: null`, mode
 *   `visual`, phase `idle`.
 *
 * Tags are the status vocabulary `statusTag.ts` already prints; where a tag depends on data the
 * table cannot see (a downloading percent, `monitored`), the entry carries the base word and the
 * facade (`service/facade.ts`) derives the printed one. `orb` is likewise the static base token
 * in the orb's own vocabulary (`soon`/`pending`/`download`/`retry`/`play`); the watch-progress
 * share of the circle stays the display's business.
 */

export type EpisodeActionSlotMode = 'liberado' | 'bloqueado' | 'visual' | 'ausente';
export type EpisodeActionSlotPhase = 'idle' | 'armed' | 'pending';

export interface EpisodeActionSlotConfig {
  action: EpisodeCardAction | null;
  mode: EpisodeActionSlotMode;
  phase: EpisodeActionSlotPhase;
}

export interface EpisodeActionStateConfig {
  primary: EpisodeActionSlotConfig;
  secondary: EpisodeActionSlotConfig;
  tag: EpisodeStatusTag | null;
  orb: string;
}

const slot = (
  action: EpisodeCardAction | null,
  mode: EpisodeActionSlotMode,
  phase: EpisodeActionSlotPhase,
): EpisodeActionSlotConfig => ({ action, mode, phase });
const liberado = (action: EpisodeCardAction, phase: EpisodeActionSlotPhase = 'idle') =>
  slot(action, 'liberado', phase);
const tag = (text: string, tone: EpisodeStatusTag['tone']): EpisodeStatusTag => ({ text, tone });

/** `baixado` row: open it, or delete it in two presses (the armed entry below is its second press). */
const downloadedEntry = (): EpisodeActionStateConfig => ({
  primary: liberado('play'),
  secondary: liberado('delete'),
  tag: tag('baixado', 'success'),
  orb: 'play',
});

/** Freezes the table, its entries, their slots and their tags — shared data nobody may rewrite. */
function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

/**
 * The single documented exception to `actionsFor`: a `missing` row's still is the play control for
 * both the pointer click and the OK key, while `actionsFor` grants only `download` (its `playable`
 * marker describes a file on disk). Declared here, next to the table entry that grants it, and
 * pinned by `evaluator.test.ts`; no other module may restate the rule.
 */
export const MISSING_PLAY_EXCEPTION = Object.freeze({
  state: 'missing',
  action: 'play',
} as const);

export const STATE_ACTION_CONFIG: Readonly<
  Record<EpisodeActionStateName, EpisodeActionStateConfig>
> = deepFreeze({
  upcoming: {
    primary: slot('play', 'visual', 'idle'),
    secondary: liberado('monitor'),
    tag: tag('aguardando lançamento', 'soon'),
    orb: 'soon',
  },
  unavailable: {
    primary: slot(null, 'ausente', 'idle'),
    secondary: slot(null, 'ausente', 'idle'),
    tag: tag('pronto para baixar', 'neutral'),
    orb: 'pending',
  },
  missing: {
    // The still is the play control by pointer and by OK: see MISSING_PLAY_EXCEPTION above.
    primary: liberado('play'),
    secondary: liberado('download'),
    tag: tag('pronto para baixar', 'neutral'),
    orb: 'pending',
  },
  'download-pending': {
    primary: liberado('play'),
    secondary: liberado('download', 'pending'),
    tag: tag(INICIANDO_DOWNLOAD_COPY, 'progress'),
    orb: 'download',
  },
  preparing: {
    primary: liberado('play'),
    secondary: liberado('cancel'),
    tag: tag(INICIANDO_DOWNLOAD_COPY, 'progress'),
    orb: 'download',
  },
  downloading: {
    primary: liberado('play'),
    secondary: liberado('cancel'),
    tag: tag('baixando', 'progress'),
    orb: 'download',
  },
  'cancel-confirming': {
    primary: slot('play', 'bloqueado', 'idle'),
    secondary: liberado('cancel', 'armed'),
    tag: tag('cancelando', 'danger'),
    orb: 'download',
  },
  'cancel-pending': {
    primary: slot('play', 'bloqueado', 'idle'),
    // Blocked like the removal marker: the wait paints disabled, not a refused click.
    secondary: slot('cancel', 'bloqueado', 'pending'),
    tag: tag('cancelando', 'danger'),
    orb: 'download',
  },
  downloaded: downloadedEntry(),
  /**
   * Spec 58: a file not yet proven playable is neutral, never the downloaded entry. Primary is the
   * verification retry (the card's own OK), the corner is the file's delete; no play, no success.
   */
  unanswered: {
    primary: liberado('retry'),
    secondary: liberado('delete'),
    tag: tag(UNVERIFIED_TAG, 'neutral'),
    orb: 'pending',
  },
  'delete-armed': {
    primary: liberado('play'),
    secondary: liberado('delete', 'armed'),
    tag: tag('baixado', 'success'),
    orb: 'play',
  },
  failed: {
    primary: liberado('retry'),
    secondary: liberado('info'),
    tag: tag('falhou', 'danger'),
    orb: 'retry',
  },
  /**
   * S8.1: the same failure, but the episode really has a file. The card's OK still re-reads the
   * playback answer (the retry that makes sense here), and the only corner is the trash — the file's
   * own verb, armed on the first press and executed on the second, exactly like `downloaded`.
   */
  'failed-with-file': {
    primary: liberado('retry'),
    secondary: liberado('delete'),
    // M-1: the word depends on the failure reason (arquivo ausente vs player indisponível), so
    // `tagOf` derives it from `state.reason` through `failedFileTag` — same rule as statusTag.
    tag: null,
    orb: 'retry',
  },
  'failed-delete-armed': {
    primary: liberado('retry'),
    secondary: liberado('delete', 'armed'),
    tag: null,
    orb: 'retry',
  },
  removing: {
    primary: slot('play', 'bloqueado', 'idle'),
    // Removal marker, not a verb: no action, and `pending` so it never validates.
    secondary: slot(null, 'liberado', 'pending'),
    tag: tag('removendo', 'danger'),
    orb: 'pending',
  },
  'monitor-pending': {
    primary: slot('play', 'bloqueado', 'idle'),
    secondary: liberado('monitor', 'pending'),
    tag: tag('aguardando lançamento', 'soon'),
    orb: 'soon',
  },
  'watch-pending': {
    primary: liberado('play', 'pending'),
    // Inherits the origin row's corner visually; carries no action of its own.
    secondary: slot(null, 'visual', 'idle'),
    tag: null,
    orb: 'play',
  },
});
