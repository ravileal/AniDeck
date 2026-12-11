import type { ReactElement, RefObject } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';
import { TvLoading } from '../TvLoading';
import { useTvStage } from '../tvStage';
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
  isOwned: (anilistId: number) => boolean;
  onFocus: (row: number, index: number) => void;
  onSelectTab: (id: TvSeasonTab) => void;
  onSelectWindow: (window: SeasonWindow) => void;
  onOpen: (anime: AnimeMetadataDTO) => void;
  onRetry: () => void;
}

export function SeasonView(props: SeasonViewProps): ReactElement {
  const { active, gridRow, gridRef, ring, sectionRef, sentinelRef, visible } = props;
  const hasEntries = visible.length > 0;
  /**
   * One selected control at a time (operator's v8 defect 3): while the top bar owns the ring, the
   * wall paints no poster. The ring's own stop is untouched — `↓` hands it back to the same line.
   */
  const painted = useTvStage().ringOwner === 'grid';

  // The focused poster's art becomes the page background (the season twin of the shelf focus
  // backdrop): only while the wall owns the ring — the top bar holding it clears the art.
  const focusedAnime =
    painted && ring.focused !== null && ring.focused.row === gridRow
      ? (visible[ring.focused.index] ?? null)
      : null;
  const backdropArt = focusedAnime?.bannerImage ?? focusedAnime?.coverImage ?? null;

  return (
    <>
      {/* Sibling of the scroller, not a child — same rule as the shelf: `.tv-home`'s edge-fade
          mask would clip a fixed child to the scroller's box and leave the top bar over plain
          document background. */}
      <div
        className="tv-focus-backdrop tv-season-backdrop"
        data-testid="tv-season-focus-backdrop"
        data-visible={backdropArt !== null}
        aria-hidden="true"
        style={{ backgroundImage: backdropArt !== null ? `url("${backdropArt}")` : undefined }}
      />
      <section
        className="tv-home tv-season"
        aria-label="Lançamentos"
        data-tv-season
        ref={sectionRef}
      >
        <SeasonHeader
          tab={props.tab}
          pasts={props.pasts}
          selected={props.selected}
          ring={ring}
          painted={painted}
          onFocus={props.onFocus}
          onSelectTab={props.onSelectTab}
          onSelectWindow={props.onSelectWindow}
        />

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
            painted={painted}
            isOwned={props.isOwned}
            onFocus={props.onFocus}
            onOpen={props.onOpen}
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
    </>
  );
}
