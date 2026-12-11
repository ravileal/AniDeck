import type { ReactElement } from 'react';
import { SectionNode } from './SectionNode';
import type { TvHomeCard, TvHomeSection } from './types';

/**
 * The wall: every section the page is showing, in order.
 *
 * This component only walks them — `SectionNode` decides which paint (the wide band, the episode
 * carousel, the poster carousel) and each of those owns its own row, which is what the ring measures
 * by section **id**, so a section inserted above never moves the key. `onActivate` is the page's
 * "open the card at this position", the same call for a click and for OK.
 */
export interface ShelfWallProps {
  view: readonly TvHomeSection[];
  /**
   * The card painted as selected, or `null` when the ring belongs to another subtree (the bar's
   * items, the search field). The page paints **one** selected control at a time, so the wall's last
   * card lets go the moment the bar carries the ring (operator's v7 defect 4).
   */
  paintedId: string | null;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  registerCard: (id: string) => (element: HTMLElement | null) => void;
  onActivate: (sectionIndex: number, index: number) => void;
  /** Cards per line of one section, as measured off its painted row (`useShelfGrids`). */
  columnsFor: (sectionIndex: number) => number;
  /** The band's full list and its pager; every other section ignores it. */
  band: {
    entries: readonly TvHomeCard[];
    index: number;
    onCycle: (direction: -1 | 1) => void;
  };
}

export function ShelfWall(props: ShelfWallProps): ReactElement {
  const { view, paintedId, registerGrid, registerCard, onActivate, columnsFor, band } = props;

  return (
    <>
      {view.map((section, sectionIndex) => (
        <SectionNode
          key={section.id}
          section={section}
          sectionIndex={sectionIndex}
          paintedId={paintedId}
          columns={columnsFor(sectionIndex)}
          registerGrid={registerGrid}
          registerCard={registerCard}
          onActivate={onActivate}
          band={band}
        />
      ))}
    </>
  );
}
