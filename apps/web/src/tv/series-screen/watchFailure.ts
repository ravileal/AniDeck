import { toApiError } from '../../api/client';
import { watchStartNotice } from '../seriesNavigation';
import type { PendingState } from './pending';

/**
 * The `POST …/watch` failure as the row's own line (T53).
 *
 * The same sentence for all three paths that can fail the request — "assistir enquanto baixa",
 * `Baixar`, and the retry of an episode with no answer — because they are the same request: the
 * shared failure table names the title and the reason, so a 409 that names a blocklist reason or a
 * busy queue prints *that* instead of one blanket sentence.
 */
export function watchFailureLine(key: string, reason: unknown): PendingState {
  const error = toApiError(reason);
  const notice = watchStartNotice(error.status, error.code, error.message);
  return { key, phase: 'error', message: notice.title, detail: notice.description };
}
