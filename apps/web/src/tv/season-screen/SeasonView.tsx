import type { ReactElement, RefObject } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';
import { TvLoading } from '../TvLoading';
import type { TvFocusApi } from '../useTvFocus';
import { SeasonFoot } from './SeasonFoot';
import { SeasonGrid } from './SeasonGrid';
import { SeasonHeader } from './SeasonHeader';
import type { SeasonWindowState } from './seasonWindowState';
import type { SeasonWindow, TvSeasonTab } from './seasonWindows';

/**
 * The screen as the viewer sees it: one header, one wall, one foot, one sentinel.
 *
 * Every decision is already made when this renders — `active` carries the pages, `state` the words,
 * the hooks the writes — so the component only says *where* each stop sits. That is what makes the
 * paint assertable as markup while the behaviour stays in the hooks beside it.
 */
export interface SeasonViewProps {
  /** The page's scrollport (`.tv-home`): the scroll pass and the observer's root. */
  sectionRef: RefObject<HTMLElement>;
  /** The painted wall, whose `grid-template-columns` is the column count. */
  gridRef: RefObject<HTMLDivElement>;
  /** The element after the foot that the scroll trigger observes. */
  sentinelRef: RefObject<HTMLDivElement>;
  tab: TvSeasonTab;
  pasts: readonly SeasonWindow[];
  selected: SeasonWindow;
  active: SeasonWindowState;
  visible: readonly AnimeMetadataDTO[];
  ring: TvFocusApi;
  gridRow: number;
  /** The line under the title while the wall is empty (a load, an error, an empty cour). */
  emptyLabel: string;
  /** The cour is being read and the wall has nothing to paint yet. */
  loading: boolean;
  /** The message of the last failed add, or `null`. */
  addError: string | null;
  /** The entry whose write is in flight, or `null`. */
  adding: number | null;
  /** The tile whose add action the ring stepped into, or `null`. */
  inAdd: number | null;
  isOwned: (anilistId: number) => boolean;
  onFocus: (row: number, index: number) => void;
  onSelectTab: (id: TvSeasonTab) => void;
  onSelectWindow: (window: SeasonWindow) => void;
  onOpen: (anime: AnimeMetadataDTO) => void;
  onAdd: (anime: AnimeMetadataDTO) => void;
  onRetry: () => void;
}

export function SeasonView(props: SeasonViewProps): ReactElement {
  const { active, addError, gridRow, gridRef, ring, sectionRef, sentinelRef, visible } = props;
  const hasEntries = visible.length > 0;

  return (
    <section className="tv-home tv-season" aria-label="Lançamentos" data-tv-season ref={sectionRef}>
      <SeasonHeader
        tab={props.tab}
        pasts={props.pasts}
        selected={props.selected}
        ring={ring}
        onFocus={props.onFocus}
        onSelectTab={props.onSelectTab}
        onSelectWindow={props.onSelectWindow}
      />

      {addError === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível adicionar à biblioteca: {addError}
        </p>
      )}

      {active.error !== null && hasEntries ? (
        <p className="tv-home-status" role="alert">
          Não foi possível carregar mais lançamentos: {active.error}
        </p>
      ) : null}

      {hasEntries ? null : props.loading ? (
        <TvLoading label="Carregando a temporada…" />
      ) : (
        <p className="tv-home-status" role="status">
          {props.emptyLabel}
        </p>
      )}

      {hasEntries ? (
        <SeasonGrid
          visible={visible}
          ring={ring}
          gridRow={gridRow}
          gridRef={gridRef}
          isOwned={props.isOwned}
          adding={props.adding}
          inAdd={props.inAdd}
          onFocus={props.onFocus}
          onOpen={props.onOpen}
          onAdd={props.onAdd}
        />
      ) : null}

      {hasEntries ? (
        <SeasonFoot
          loading={active.loading}
          hasNext={active.hasNext}
          error={active.error}
          count={visible.length}
          onRetry={props.onRetry}
        />
      ) : null}

      <div
        ref={sentinelRef}
        className="tv-season-sentinel"
        aria-hidden="true"
        data-tv-season-sentinel
      />
    </section>
  );
}
