import type { EpisodeStatusTag } from '../../statusTag';
import { STATE_ACTION_CONFIG } from '../media-item/double-button/stateActionConfig';
import type { EpisodeCardHandlers } from '../types';
import { dispatchPress as runDispatchPress } from './dispatch';
import type { DispatchPressInput, DispatchPressResult } from './dispatch';
import { evaluate, InvalidTransitionError } from './evaluator';
import type { EpisodeActionSlotName } from './evaluator';
import { slotSpecFor } from './slotSpec';
import type { EpisodeActionSlotSpec } from './slotSpec';
import type { EpisodeActionState } from './state';
import { orbOf, tagOf } from './tagOrb';

export type { EpisodeActionRing, EpisodeActionSlotSpec } from './slotSpec';
export type { DispatchPressInput, DispatchPressResult } from './dispatch';
export { intentFor } from './dispatch';

export interface EpisodeCardActionConfig {
  primary: EpisodeActionSlotSpec;
  secondary: EpisodeActionSlotSpec;
  tag: EpisodeStatusTag | null;
  orb: string;
}

export type EpisodePressResult = { ok: true } | { ok: false; error: InvalidTransitionError };

export class EpisodeActionService {
  lastError: InvalidTransitionError | null = null;

  getCardConfig(state: EpisodeActionState): EpisodeCardActionConfig {
    const entry = STATE_ACTION_CONFIG[state.state];
    return {
      primary: slotSpecFor(state, 'primary', entry.primary),
      secondary: slotSpecFor(state, 'secondary', entry.secondary),
      tag: tagOf(state),
      orb: orbOf(state),
    };
  }

  press(
    slot: EpisodeActionSlotName,
    state: EpisodeActionState,
    handlers: EpisodeCardHandlers,
  ): EpisodePressResult {
    let decision;
    try {
      decision = evaluate(state, slot);
    } catch (error) {
      if (error instanceof InvalidTransitionError) {
        this.lastError = error;
        return { ok: false, error };
      }
      throw error;
    }
    const handler = handlers[decision.action];
    if (handler !== undefined) handler();
    this.lastError = null;
    return { ok: true };
  }

  async dispatchPress(input: DispatchPressInput): Promise<DispatchPressResult> {
    const result = await runDispatchPress(input);
    this.lastError = result.ok ? null : result.error;
    return result;
  }
}

export const episodeActionService = new EpisodeActionService();
