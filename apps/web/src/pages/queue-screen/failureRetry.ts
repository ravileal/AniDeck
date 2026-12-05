import type { EpisodeDTO } from '../../api/types';
import type { EpisodeActionsState } from './episodeActions';

/**
 * The retry a failed row's modal offers, chosen from the row's own state (T85).
 *
 * The dialog must not invent an action: a `failed` download and a preparation the player refused
 * are two different retries in this cell (`retry` and `retryPrepare`), and the modal runs whichever
 * the row itself would. Returning `undefined` for any other kind keeps the dialog honest — it then
 * explains the failure without promising a verb the row does not have.
 */
export interface FailureRetryHandlers {
  onRetry: (episode: EpisodeDTO) => void;
  onRetryPrepare: (episode: EpisodeDTO) => void;
}

export const failureRetry = (
  state: EpisodeActionsState,
  handlers: FailureRetryHandlers,
): ((episode: EpisodeDTO) => void) | undefined => {
  if (state.kind === 'failed') return handlers.onRetry;
  if (state.kind === 'preparation-failed') return handlers.onRetryPrepare;
  return undefined;
};
