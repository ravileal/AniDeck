import { createElement, useCallback, useState } from 'react';
import { useToast } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import type { ApiError } from '../../api/client';
import { grabRelease } from '../../api/queue';
import type { GrabSelection } from '../../api/queue';
import { episodeFailureNotice } from '../../api/series';
import type { QueueItemDTO, ReleaseDTO } from '../../api/types';

/**
 * The one grab pipeline (T19.2): `ReleaseTable`, the episode row and the options modal all post
 * `POST /api/v1/queue` and need the same feedback. The optional `selection` carries the season and
 * episodes of a click (T19.3); a season release leaves it empty and asks for the whole torrent.
 * Moving it here keeps the success toast, the `release_blocked` 409 and the busy id identical on
 * every surface instead of copied three times.
 */

export type GrabReleaseResult =
  /** The queue row the api answered (202 fresh grab, 200 idempotent replay). */
  | { ok: true; item: QueueItemDTO }
  /** `blocked` is the 409 `release_blocked` error; `null` means another failure was already toasted. */
  | { ok: false; blocked: ApiError | null };

export interface GrabReleaseHook {
  /** Release id being sent right now; `null` when idle. */
  grabbingId: number | null;
  grab: (release: ReleaseDTO, selection?: GrabSelection) => Promise<GrabReleaseResult>;
}

export const useGrabRelease = (): GrabReleaseHook => {
  const toast = useToast();
  const [grabbingId, setGrabbingId] = useState<number | null>(null);

  const grab = useCallback(
    async (release: ReleaseDTO, selection: GrabSelection = {}): Promise<GrabReleaseResult> => {
      setGrabbingId(release.id);
      try {
        const item = await grabRelease(release.id, selection);
        toast.showToast({
          title: 'Download na fila',
          // No JSX in this `.ts` module: the hook is the shared pipeline, not a component.
          description: createElement(
            'span',
            null,
            `Item ${item.id.slice(0, 8)} criado. `,
            createElement('a', { className: 'app-link', href: '/queue' }, 'Ver fila'),
          ),
          tone: 'success',
        });
        return { ok: true, item };
      } catch (reason: unknown) {
        const error = toApiError(reason);
        if (error.status === 409 && error.code === 'release_blocked') {
          return { ok: false, blocked: error };
        }
        // T53: the shared per-reason table, never one generic sentence. `already_active` is the
        // 409 a released grab can now hit, and it names the download that is already running.
        const notice = episodeFailureNotice(error);
        toast.showToast({
          title: notice.title,
          description: notice.description,
          tone: 'danger',
        });
        return { ok: false, blocked: null };
      } finally {
        setGrabbingId(null);
      }
    },
    [toast],
  );

  return { grabbingId, grab };
};
