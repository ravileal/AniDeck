import { useCallback, useMemo, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { ApiError } from '../../api/client';
import { useEpisodeTransfers } from '../episode/useEpisodeTransfers';
import type { EpisodeData } from '../episode/useEpisodeData';
import { episodeRow } from '../episode/row';
import type { TvEpisodeRow } from '../episode/row';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import { episodeKey } from '../seriesNavigation';
import { seriesChips } from '../tvSeriesScreen';
import type { TvChip } from '../tvSeriesScreen';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import { chipHint, seriesPaint } from './screenData';
import type { SeriesPaint } from './screenData';
import type { EpisodeActions } from './useEpisodeActions';
import type { SeriesRemoval } from './useSeriesRemoval';
import { useSeriesActivate } from './useSeriesActivate';
import { useSeriesRing } from './useSeriesRing';
import type { SeriesRing } from './useSeriesRing';
import type { SeriesSituationState } from './useSeriesSituation';
import type { PendingState } from './pending';

/** A screen built by a unit test needs no season read; only the live screen has one to re-run. */
const noop = (): void => {};

/** The season as the ring paints it, plus the failure dialog's open row (T87) — all readings. */
export interface SeriesScreenOptions {
  seriesId: number;
  series: TvSeriesDetail | null;
  /** The season in display order. */
  episodes: readonly TvEpisode[];
  playbackOf: EpisodeData['playbackOf'];
  loading: boolean;
  error: ApiError | null;
  /** `true` once every identity of the season has an answer — an empty season needs it to speak. */
  answered: boolean;
  /** Re-reads the season: the terminal queue frame asks for it, once per transition. */
  reload?: () => void;
  situation: SeriesSituationState;
  actions: EpisodeActions;
  removal: SeriesRemoval;
  /** The corner the trash must enter: written by the ring, read by the removal. */
  subfocusRef: MutableRefObject<RowSubfocus | null>;
  /** The section that scrolls. */
  pageRef: RefObject<HTMLElement>;
  /** The row's own wait, when a write is on the wire. */
  pending?: PendingState | null;
  leaveToLibrary: () => void;
}

/** What the layout paints, and the ring whose stops it paints it from. */
export interface SeriesScreenState {
  rows: TvEpisodeRow[];
  chips: TvChip[];
  paint: SeriesPaint;
  /** The sentence under the chips (removal stop, focused chip, or the untouched column). */
  hint: string;
  /** The api answered and the season has no episodes. */
  empty: boolean;
  screen: SeriesRing;
  /** The failed row whose dialog is open, and the two ways it changes (T87). */
  failure: { key: string | null; open: (key: string) => void; close: () => void };
}

export function useSeriesScreen(options: SeriesScreenOptions): SeriesScreenState {
  const {
    seriesId,
    series,
    episodes,
    playbackOf,
    loading,
    error,
    answered,
    reload,
    situation,
    actions,
    removal,
    subfocusRef,
    pageRef,
    pending,
    leaveToLibrary,
  } = options;
  // The client's own verdict per row: the only evidence that may say a row is downloading. This is a
  // continuous subscription: an operator can start a download while this screen is already open, and
  // the season is not re-read until a row finishes — a gate on a cancelable row at mount (spec 14)
  // would lose those frames forever. One hook keeps exactly one EventSource for the whole screen.
  const transfers = useEpisodeTransfers(seriesId, episodes, true, reload ?? noop);
  const { removalKey, removingDelete, noticeKey, disarmDelete, deleteRow } = removal;
  /** T87: the failure's dialog is screen state now, because the ring's OK and the corner share it. */
  const [failureKey, setFailureKey] = useState<string | null>(null);
  const openFailure = useCallback((key: string): void => setFailureKey(key), []);
  const closeFailure = useCallback((): void => setFailureKey(null), []);
  const rows = useMemo<TvEpisodeRow[]>(() => {
    // One clock for the whole list: two rows must not disagree about "now" by a millisecond, and
    // `airDate > now` is what decides `Em breve` (S2, pedido 4).
    const now = Date.now();
    return episodes.map((episode) =>
      episodeRow(episode, playbackOf(episode), now, {
        removal:
          removalKey === episodeKey(episode)
            ? {
                active: true,
                undoOpen: noticeKey === episodeKey(episode),
                busy: removingDelete === episodeKey(episode),
              }
            : null,
        downloadPercent: transfers.get(episodeKey(episode))?.percent ?? null,
        transfer: transfers.get(episodeKey(episode)) ?? null,
      }),
    );
  }, [episodes, transfers, playbackOf, removalKey, removingDelete, noticeKey]);
  const finished = series?.airingStatus === 'FINISHED';
  const chips = useMemo<TvChip[]>(
    () => (finished ? [] : seriesChips(situation.liveTracking)),
    [finished, situation.liveTracking],
  );
  /** The OK of the screen, resolved against the stop the ring names. */
  const activate = useSeriesActivate({
    chips,
    rows,
    removalKey,
    pending: pending ?? null,
    subfocusRef,
    leaveToLibrary,
    toggleMonitoring: situation.toggleMonitoring,
    removeSeriesNow: removal.removeSeriesNow,
    downloadOnly: actions.downloadOnly,
    activateRow: actions.activateRow,
    startWatch: actions.startWatch,
    retryRow: actions.retryRow,
    openFailure,
  });
  /**
   * Escape and the webOS back key, with the row's own actions in front of them: a control the ring
   * stepped into is what "back" leaves, and only with nothing entered does the key mean the shelf.
   */
  const handleBack = useCallback((): void => {
    const entering = subfocusRef.current?.current() ?? null;
    // `←` inside the trash or the cancel corner goes back to the still; everything else is the way
    // out of the screen (as it always was: an entered download does not trap the key).
    if (entering !== null && entering.verb !== 'download') {
      if (entering.verb === 'delete') disarmDelete();
      subfocusRef.current?.leave();
      return;
    }
    leaveToLibrary();
  }, [disarmDelete, leaveToLibrary, subfocusRef]);
  const screen = useSeriesRing({
    seriesId,
    series,
    rows,
    chips,
    removalKey,
    noticeKey,
    disarmDelete,
    activate,
    handleBack,
    subfocusRef,
    pageRef,
    downloadOnly: actions.downloadOnly,
    retryRow: actions.retryRow,
    cancelRow: actions.cancelRow,
    deleteRow,
    monitorRow: actions.monitorRow,
    openFailure,
    activateRow: actions.activateRow,
  });

  return {
    rows,
    chips,
    screen,
    paint: seriesPaint(series),
    hint:
      finished && !screen.removeStopFocused
        ? 'série finalizada; novos episódios não serão monitorados'
        : chipHint(screen.removeStopFocused, screen.focusedChip),
    empty: !loading && error === null && answered && rows.length === 0,
    failure: { key: failureKey, open: openFailure, close: closeFailure },
  };
}
