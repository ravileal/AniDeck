import { useCallback } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { playbackTarget } from '../../player/playbackTarget';
import { playerLabel } from '../seriesNavigation';
import { tvFocusMemory, tvSeriesFocus } from '../tvFocusMemory';
import { tvPlayState } from '../tvPlayState';
import type { TvEpisodeRow } from '../episode/row';
import type { TvSeriesDetail } from '../tvSeriesApi';
import type { PendingState } from './pending';

/**
 * Opens the player — **in this app**, on its own route (T38), never a modal: remote keys do not
 * cross an iframe.
 *
 * The stop is written first (`stopPolling`), because the series screen is re-entered — and re-reads
 * the season — when the player closes, and a wait left running would race that read. Only a playback
 * whose target is mountable leaves the screen. The row is remembered under the series' own focus key
 * so the ring lands back on it when the document returns.
 */
export interface OpenPlayerOptions {
  seriesId: number;
  navigate: NavigateFunction;
  /** The season, for the player's title line. */
  series: TvSeriesDetail | null;
  /** Ends the "assistir enquanto baixa" wait before the route changes. */
  stopPolling: () => void;
  /** The row's own line: opening the player clears it. */
  setPending: (state: PendingState | null) => void;
}

export function useOpenPlayer(options: OpenPlayerOptions): (row: TvEpisodeRow) => void {
  const { seriesId, navigate, series, stopPolling, setPending } = options;

  return useCallback(
    (row: TvEpisodeRow): void => {
      const answer = row.answer;
      if (answer === null || playbackTarget(answer) === null) return;
      stopPolling();
      setPending(null);
      tvFocusMemory.remember(tvSeriesFocus(seriesId), row.key);
      const seriesRoute = Number.isSafeInteger(seriesId) && seriesId > 0 ? seriesId : null;
      navigate('/tv/play', {
        state: tvPlayState({
          playback: answer,
          title: playerLabel(row.season, row.number, series?.titleRomaji ?? null),
          seriesId: seriesRoute,
          episodeId: row.episodeId,
          // Born on the series page: Voltar returns to it, never to the home (defeito 10).
          returnTo: seriesRoute === null ? '/tv' : `/tv/series/${seriesRoute}`,
          // No subtitle preference travels: the player derives the track from the file, and the
          // answer's own `playback.subtitle` is the verdict the screen already shows (T40 §7).
        }),
      });
    },
    [navigate, series?.titleRomaji, seriesId, setPending, stopPolling],
  );
}
