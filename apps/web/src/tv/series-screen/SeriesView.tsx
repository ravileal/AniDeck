import type { ReactElement, RefObject } from 'react';
import { EpisodeList } from '../episode/EpisodeList';
import type { TvEpisodeRow } from '../episode/row';
import { CHIP_ROW, REMOVE_ROW } from '../tvSeriesScreen';
import { useTvStage } from '../tvStage';
import type { TvSeriesDetail } from '../tvSeriesApi';
import type { PendingState } from './pending';
import { SeriesBackdrop } from './SeriesBackdrop';
import { SeriesFacts } from './SeriesFacts';
import { SeriesStatus } from './SeriesStatus';
import { SituationColumn } from './SituationColumn';
import type { EpisodeActions } from './useEpisodeActions';
import type { SeriesRemoval } from './useSeriesRemoval';
import type { SeriesScreenState } from './useSeriesScreen';
import type { SeriesSituationState } from './useSeriesSituation';

/**
 * The screen as the viewer sees it: three columns, one ring, one toast.
 *
 * Every decision is already made when this renders — `state` carries the rows, the chips and the
 * left column's words, the hooks carry the writes. The component only says *where* each stop sits,
 * which is why it can be asserted as markup instead of as behaviour.
 */
export interface SeriesViewProps {
  /** The section itself: the element the season's band is measured inside. */
  pageRef: RefObject<HTMLElement>;
  /** The season as the ring paints it (`useSeriesScreen`). */
  state: SeriesScreenState;
  /** The season on screen, or `null` while it is being read. */
  series: TvSeriesDetail | null;
  removal: SeriesRemoval;
  actions: EpisodeActions;
  situation: SeriesSituationState;
  status: { error: string | null; loading: boolean };
  /** The row's own line while a write runs, or `null`. */
  pending: PendingState | null;
  removingSeries: boolean;
  /** The screen's one way out: the round button, Escape and the webOS back key. */
  leaveToLibrary: () => void;
}

export function SeriesView(props: SeriesViewProps): ReactElement {
  const { pageRef, state, series, removal, actions, situation, status, pending } = props;
  const { rows, chips, paint, hint, empty, screen } = state;
  const { ring, subfocus, stopIndex, press, removeStopFocused } = screen;
  const { armedDelete, removingDelete, removalKey, noticeKey, deleteRow } = removal;
  /**
   * One selected control at a time (operator's v8 defect 3): while the top bar owns the ring, the
   * episode list paints no row and no chip. The ring's stop is untouched — `↓` gives it back.
   */
  const painted = useTvStage().ringOwner === 'grid';
  const isFocused = (row: number, index: number): boolean => painted && ring.isFocused(row, index);

  return (
    <section
      className="tv-series"
      aria-label="Série na TV"
      data-tv-series
      data-removing={props.removingSeries ? 'true' : 'false'}
      ref={pageRef}
    >
      <SeriesBackdrop
        backdrop={paint.backdrop}
        backFocused={isFocused(0, 0)}
        backRef={ring.registerCard(0, 0)}
        onBack={props.leaveToLibrary}
        onActivate={screen.activateFromBanner}
      />

      <div className="tv-series-info">
        <SeriesFacts series={series} paint={paint} />

        <SituationColumn
          chips={chips}
          ring={ring}
          hint={hint}
          hasSeries={series !== null}
          painted={painted}
          removeStopFocused={removeStopFocused}
          removingSeries={props.removingSeries}
          notice={situation.notice}
          flash={situation.flash}
          onFocusChip={(index: number) => screen.focusByPointer({ row: CHIP_ROW, index })}
          onActivateChip={(index: number) => screen.activateByPointer({ row: CHIP_ROW, index })}
          onFocusRemove={() => screen.focusByPointer({ row: REMOVE_ROW, index: 0 })}
          onRemove={() => {
            screen.focusByPointer({ row: REMOVE_ROW, index: 0 });
            void removal.removeSeriesNow();
          }}
        />
      </div>

      <EpisodeList
        rows={rows}
        ring={{
          stopOf: (key: string) => stopIndex.get(key) ?? null,
          registerCard: ring.registerCard,
          isFocused,
        }}
        subfocus={subfocus}
        removal={{ key: removalKey, noticeKey, busyKey: removingDelete }}
        pending={pending}
        armedKey={armedDelete}
        failureKey={state.failure.key}
        onOpenFailure={state.failure.open}
        onCloseFailure={state.failure.close}
        seriesTitle={series?.titleRomaji ?? undefined}
        press={press}
        actions={{
          activate: actions.activateRow,
          download: (row: TvEpisodeRow) => void actions.downloadOnly(row),
          cancel: subfocus.pressCancel,
          delete: (row: TvEpisodeRow) => void deleteRow(row),
          retry: actions.retryRow,
          monitor: (row: TvEpisodeRow) => void actions.monitorRow(row),
          focusAt: screen.focusByPointer,
          activateAt: screen.activateByPointer,
        }}
      />

      <SeriesStatus error={status.error} loading={status.loading} empty={empty} />
      {/*
        T85: the sofa prints **no toast**. A removed row says `removido` on the card itself for the
        length of its notice, and a notification in the corner of a 10-foot screen is a second
        grammar for the same fact.
      */}
    </section>
  );
}
