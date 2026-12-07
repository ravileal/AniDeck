import type { EpisodeCardAction } from '../../actions';
import type { ActionContext, ActionEvent, ActionResult } from './actionContract';
import { runAction } from './actionRunner';
import { evaluate, InvalidTransitionError } from './evaluator';
import type { EpisodeActionSlotName } from './evaluator';
import type { EpisodeIntentId, EpisodeIntentRegistry } from './intentRegistry';
import type { EpisodeActionState } from './state';

export type DispatchPressResult =
  | { ok: true; result: ActionResult<unknown>; intentId: EpisodeIntentId }
  | { ok: false; error: InvalidTransitionError };

export function intentFor(action: EpisodeCardAction, state: EpisodeActionState): EpisodeIntentId {
  switch (action) {
    case 'play':
      return 'watch';
    case 'retry':
      return 'retry';
    case 'download':
      return 'download';
    case 'cancel':
      return 'cancel-download';
    case 'delete':
      return 'delete-file';
    case 'info':
      return 'show-reason';
    case 'monitor':
      return state.monitored ? 'unmonitor' : 'monitor';
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

export interface DispatchPressInput {
  slot: EpisodeActionSlotName;
  state: EpisodeActionState;
  registry: EpisodeIntentRegistry;
  ctx?: ActionContext;
  onEvent?: (event: ActionEvent) => void;
}

export async function dispatchPress(input: DispatchPressInput): Promise<DispatchPressResult> {
  let decision;
  try {
    decision = evaluate(input.state, input.slot);
  } catch (error) {
    if (error instanceof InvalidTransitionError) return { ok: false, error };
    throw error;
  }

  const intentId = intentFor(decision.action, input.state);
  const action = input.registry[
    intentId
  ] as unknown as import('./actionContract').AnyUserIntentAction;
  const ctx = input.ctx ?? { signal: new AbortController().signal };
  const result = await runAction(action, ctx, undefined, input.onEvent);
  return { ok: true, result, intentId };
}
