import type { EpisodeStatusTag } from '../../statusTag';
import { STATE_ACTION_CONFIG } from '../media-item/double-button/stateActionConfig';
import type { EpisodeCardHandlers } from '../types';
import { evaluate, InvalidTransitionError } from './evaluator';
import type { EpisodeActionSlotName } from './evaluator';
import { slotSpecFor } from './slotSpec';
import type { EpisodeActionSlotSpec } from './slotSpec';
import type { EpisodeActionState } from './state';
import { orbOf, tagOf } from './tagOrb';

export type { EpisodeActionRing, EpisodeActionSlotSpec } from './slotSpec';

/**
 * The facade: the only contact the card components have with the action rules.
 *
 * `getCardConfig` reads the fixed table and interpolates the episode's own data — the spoken
 * labels, the ring each corner wears, and the `data-*` markers the stylesheet and the specs read
 * (built in `slotSpec.ts`, with the status word and orb in `tagOrb.ts`). `press` validates through
 * the evaluator first and only then delegates to the screen's handler: an invalid press is caught
 * at this border, kept in `lastError`, and never reaches a handler. Components paint what this
 * facade hands them; they never call the API and never decide a permission.
 */

export interface EpisodeCardActionConfig {
  primary: EpisodeActionSlotSpec;
  secondary: EpisodeActionSlotSpec;
  tag: EpisodeStatusTag | null;
  orb: string;
}

export type EpisodePressResult = { ok: true } | { ok: false; error: InvalidTransitionError };

export class EpisodeActionService {
  /** The last refused press, kept at this border so the screen can show why nothing happened. */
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

  /**
   * Validates the press before delegating: a refused transition returns `{ ok: false, error }`
   * without touching any handler; a valid one calls its handler exactly once. A valid press whose
   * handler the screen has not wired yet is a successful no-op — validation passed, there is
   * simply nobody to call.
   */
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
}

/** The shared facade instance the screens paint from. */
export const episodeActionService = new EpisodeActionService();
