import { allows } from '../../actions';
import type { EpisodeCardAction } from '../../actions';
import type { EpisodeCardKind, EpisodeCardState } from '../../state';
import {
  MISSING_PLAY_EXCEPTION,
  STATE_ACTION_CONFIG,
} from '../media-item/double-button/stateActionConfig';
import type { EpisodeActionState, EpisodeActionStateName } from './state';

/**
 * The transition check of the action service: given the flattened state and a slot, decide whether
 * pressing it means anything.
 *
 * A press is valid only when the table grants the slot (`liberado`), the slot is not already
 * waiting (`pending`), and — in `preparing`/`downloading`, as in `actionsFor` — the episode data
 * allows the verb (`play` needs `playable`, `cancel` needs `cancelable`). Two-press verbs
 * (`cancel`, `delete`) answer `arm` on their first press —
 * the screen's own confirmation machine (`useRowSubfocus`/`useRowDeleteArm`) owns the question from
 * there — and `execute` once the phase is `armed`. Every other valid press is an `execute`.
 * Anything else throws `InvalidTransitionError` with the state, slot and reason attached, so the
 * caller can say exactly which transition was refused instead of guessing.
 */

export type EpisodeActionSlotName = 'primary' | 'secondary';

export type EpisodeActionDecision =
  { kind: 'execute'; action: EpisodeCardAction } | { kind: 'arm'; action: EpisodeCardAction };

/** The refused press, as data: which state, which slot, and why it does not hold. */
export class InvalidTransitionError extends Error {
  readonly state: EpisodeActionStateName;
  readonly slot: EpisodeActionSlotName;
  readonly reason: string;

  constructor(state: EpisodeActionStateName, slot: EpisodeActionSlotName, reason: string) {
    super(`invalid transition: ${slot} slot in state ${state} (${reason})`);
    this.name = 'InvalidTransitionError';
    this.state = state;
    this.slot = slot;
    this.reason = reason;
  }
}

/** Verbs that ask before they act: the first press arms the question, the second executes. */
const TWO_PRESS: ReadonlySet<EpisodeCardAction> = new Set(['cancel', 'delete']);

/**
 * The card kind behind every flattened state. `deriveActionState` always fills `origin`, so a real
 * row reads its own kind; this map covers hand-built overlay states. No state is exempt: a
 * `cancel-confirming` row built from a `downloaded` card is still asking that card's permission.
 */
const CARD_KIND: Readonly<Record<EpisodeActionStateName, EpisodeCardKind>> = Object.freeze({
  upcoming: 'upcoming',
  unavailable: 'unavailable',
  missing: 'missing',
  'download-pending': 'missing',
  preparing: 'preparing',
  downloading: 'downloading',
  'cancel-confirming': 'downloading',
  'cancel-pending': 'downloading',
  downloaded: 'downloaded',
  unanswered: 'unanswered',
  'delete-armed': 'downloaded',
  failed: 'failed',
  'failed-with-file': 'failed',
  'failed-delete-armed': 'failed',
  removing: 'removing',
  'monitor-pending': 'upcoming',
  'watch-pending': 'downloaded',
});

/**
 * Rebuilds the whole card a flattened state came from — never `null`. The permission table is read
 * through `allows` for every origin, so a slot cannot grant a verb the origin card never owned.
 */
function cardOf(state: EpisodeActionState): EpisodeCardState {
  const kind = state.origin ?? CARD_KIND[state.state];
  switch (kind) {
    case 'upcoming':
      return { kind, airDate: null, note: '', monitored: state.monitored };
    case 'unavailable':
      return { kind, reason: 'no_release' };
    case 'preparing':
      return { kind, playable: state.playable };
    case 'downloading':
      return {
        kind,
        percent: state.percent ?? 0,
        cancelable: state.cancelable,
        playable: state.playable,
        transfer: {
          kind: state.transferKind ?? 'undetermined',
          percent: state.transferPercent ?? null,
        },
      };
    case 'failed':
      return {
        kind,
        reason: state.reason ?? 'download_failed',
        retryable: true,
        hasFile: state.hasFile === true,
      };
    case 'removing':
      return { kind, undoOpen: false, busy: true };
    default:
      return { kind };
  }
}

/**
 * The episode-data gate behind the granting table. It asks `allows` — the same table `actionsFor`
 * reads — for **every** verb, including the trash a failed row with a file now owns (S8.1), instead
 * of restating a permission here. The only bypass is the declared `MISSING_PLAY_EXCEPTION` for the
 * still of a settled `missing` row; an overlay over that row does not inherit it. Returns the refusal
 * reason, or `null` when the data lets the verb through.
 */
function dataGateReason(state: EpisodeActionState, action: EpisodeCardAction): string | null {
  const card = cardOf(state);
  const declaredException =
    state.state === MISSING_PLAY_EXCEPTION.state &&
    card.kind === MISSING_PLAY_EXCEPTION.state &&
    action === MISSING_PLAY_EXCEPTION.action;
  if (declaredException || allows(card, action)) return null;
  return action === 'play'
    ? 'not playable'
    : action === 'cancel'
      ? 'not cancelable'
      : 'not allowed';
}

export function evaluate(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
): EpisodeActionDecision {
  const entry = STATE_ACTION_CONFIG[state.state];
  const spec = slot === 'primary' ? entry.primary : entry.secondary;

  if (spec.mode !== 'liberado') {
    throw new InvalidTransitionError(state.state, slot, `slot is ${spec.mode}`);
  }
  if (spec.action === null) {
    throw new InvalidTransitionError(
      state.state,
      slot,
      slot === 'secondary' && state.state === 'removing' ? 'removal marker' : 'no action',
    );
  }
  if (spec.phase === 'pending') {
    throw new InvalidTransitionError(state.state, slot, 'slot is pending');
  }
  // The table grants the slot; the episode's own facts can still refuse the verb, as actionsFor does.
  const gateReason = dataGateReason(state, spec.action);
  if (gateReason !== null) {
    throw new InvalidTransitionError(state.state, slot, gateReason);
  }
  if (spec.phase === 'idle' && TWO_PRESS.has(spec.action)) {
    return { kind: 'arm', action: spec.action };
  }
  return { kind: 'execute', action: spec.action };
}
