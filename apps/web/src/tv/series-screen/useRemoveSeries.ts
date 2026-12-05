import { useCallback, useState } from 'react';
import type { RefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { toApiError } from '../../api/client';
import type { RemovalWindow } from '../../components/undo';
import { REMOVAL_ANIMATION_MS } from '../tvSeriesScreen';
import { removeTvSeries } from '../tvSeriesApi';

/**
 * `Remover da biblioteca` (T44, one press since T54): the series' own destructive verb.
 *
 * `deleteFiles=false` is spelled out: on a television the files staying on the server is the only
 * sensible outcome. After the `204` the route names a series that no longer exists, so the screen
 * leaves for the shelf instead of re-reading a 404. The route change waits for the leave animation,
 * so the viewer sees the card go instead of the screen blinking away.
 */
export interface RemoveSeriesOptions {
  seriesId: number;
  /** `true` while the screen is mounted; a continuation after unmount navigates nothing. */
  alive: RefObject<boolean>;
  navigate: NavigateFunction;
  /** The screen's removal notice: removing the series closes it, there is nothing left to say. */
  notice: RemovalWindow;
  clearMessages: () => void;
  setNotice: (value: string | null) => void;
}

export interface RemoveSeries {
  /** `true` while the series' own removal is in flight (the button says `Removendo…`). */
  removingSeries: boolean;
  removeSeriesNow: () => Promise<void>;
}

export function useRemoveSeries(options: RemoveSeriesOptions): RemoveSeries {
  const { seriesId, alive, navigate, notice, clearMessages, setNotice } = options;
  /** The removal write is in flight; a second press must not send another DELETE. */
  const [removingSeries, setRemovingSeries] = useState(false);

  const removeSeriesNow = useCallback(async (): Promise<void> => {
    if (removingSeries || !Number.isInteger(seriesId) || seriesId <= 0) return;
    setRemovingSeries(true);
    clearMessages();
    notice.close();
    try {
      await Promise.all([
        removeTvSeries(seriesId, { deleteFiles: false }),
        new Promise<void>((resolve) => window.setTimeout(resolve, REMOVAL_ANIMATION_MS)),
      ]);
      if (!alive.current) return;
      navigate('/tv');
    } catch (reason: unknown) {
      if (!alive.current) return;
      setRemovingSeries(false);
      setNotice(`Não foi possível remover a série: ${toApiError(reason).message}`);
    }
  }, [alive, clearMessages, navigate, notice, removingSeries, seriesId, setNotice]);

  return { removingSeries, removeSeriesNow };
}
