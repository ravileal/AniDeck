import { allows } from '../../actions';
import type { EpisodeCardAction } from '../../actions';
import type { EpisodeCardKind, EpisodeCardState } from '../../state';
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
 * Overlay states whose permission question is still the origin card's: a cancel confirmation and
 * its pending wait are both a `downloading` row asking for the same verb.
 */
const GATE_KIND: Partial<Record<EpisodeActionStateName, EpisodeCardKind>> = Object.freeze({
  'cancel-confirming': 'downloading',
  'cancel-pending': 'downloading',
});

/**
 * Rebuilds the card facts an in-flight row came from. `deriveActionState` always fills `origin`, so
 * a real row reads its own kind; the map covers hand-built overlay states. A row outside the two
 * gated kinds has no data question — its slot table entry already decided the press.
 */
function gatedCardOf(state: EpisodeActionState): EpisodeCardState | null {
  const kind = state.origin ?? GATE_KIND[state.state] ?? state.state;
  if (kind === 'preparing') return { kind, playable: state.playable };
  if (kind === 'downloading')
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
  return null;
}

/**
 * The episode-data gate behind the granting table. It asks `allows` — the same permission table
 * `actionsFor` reads — instead of restating the playable/cancelable rules here. Returns the refusal
 * reason, or `null` when the data lets the verb through.
 */
function dataGateReason(state: EpisodeActionState, action: EpisodeCardAction): string | null {
  if (action !== 'play' && action !== 'cancel') return null;
  const card = gatedCardOf(state);
  if (card === null || allows(card, action)) return null;
  return action === 'play' ? 'not playable' : 'not cancelable';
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
