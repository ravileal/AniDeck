import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../api/client';
import { fetchQueueSwaps } from '../../api/queue';
import { QUEUE_SWAP_WINDOW_HOURS } from '../../api/queueSwap';
import type { QueueSwapReportDTO } from '../../api/types';
import { swapBannerFacts } from './swapBanner';
import type { SwapBannerFacts } from './swapBanner';

/**
 * The recent-swaps read behind the banner (T28.4), independent of the stream on purpose: a slow or
 * failing read must never hold the list the user is watching, so a failure only logs and the banner
 * simply stays absent.
 *
 * Dismissal lasts the session — never localStorage: a reload is a fresh look at the queue.
 */

export interface RecentSwapsResult {
  /** The banner's sentence and newest swap; `null` when there is nothing to announce. */
  facts: SwapBannerFacts | null;
  dismissed: boolean;
  dismiss: () => void;
  /** Re-reads the window: on mount, after a retry/cancel, on "Atualizar" and on a resync. */
  refresh: () => void;
}

export function useRecentSwaps(): RecentSwapsResult {
  const [report, setReport] = useState<QueueSwapReportDTO | null>(null);
  const [generation, setGeneration] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    void fetchQueueSwaps(QUEUE_SWAP_WINDOW_HOURS, { signal: controller.signal }).then(
      (answer) => {
        if (active) setReport(answer);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        console.warn('Falha ao carregar trocas de torrent:', toApiError(reason).message);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [generation]);

  const refresh = useCallback((): void => setGeneration((value) => value + 1), []);
  const dismiss = useCallback((): void => setDismissed(true), []);

  return { facts: swapBannerFacts(report), dismissed, dismiss, refresh };
}
