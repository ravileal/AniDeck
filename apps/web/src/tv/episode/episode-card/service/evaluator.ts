import type { EpisodeCardAction } from '../../actions';
import { STATE_ACTION_CONFIG } from '../media-item/double-button/stateActionConfig';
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
 * The episode-data gate behind the granting table, mirroring `actionsFor`: an in-flight row may
 * only be watched while it is playable and cancelled while the queue still allows it. Returns the
 * refusal reason, or `null` when the data lets the verb through.
 */
function dataGateReason(state: EpisodeActionState, action: EpisodeCardAction): string | null {
  if (
    action === 'play' &&
    (state.state === 'preparing' || state.state === 'downloading') &&
    state.playable !== true
  )
    return 'not playable';
  if (
    action === 'cancel' &&
    (state.state === 'downloading' || state.state === 'cancel-confirming') &&
    state.cancelable !== true
  )
    return 'not cancelable';
  return null;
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
