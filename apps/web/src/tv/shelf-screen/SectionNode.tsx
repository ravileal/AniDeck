import type { ReactElement } from 'react';
import { ContinueBand } from './ContinueBand';
import { EpisodeRow } from './EpisodeRow';
import { ShelfSection } from './ShelfSection';
import type { TvHomeCard, TvHomeSection } from './types';

/**
 * One section of the home, painted as what it is: the wide band (one entry, its own pager), the
 * carousel of episode cards, or the carousel of posters.
 *
 * The dispatch lives here instead of inside `ShelfWall`'s walk so each paint stays a small
 * component with one reason to change, and so the wall's map is the same two statements it always
 * was. A band section is only built with entries (`buildSections` leaves an empty shelf out), so the
 * `null` below is a type floor, never a painted state.
 */
export interface SectionNodeProps {
  section: TvHomeSection;
  sectionIndex: number;
  /** The card painted as selected, or `null` while another subtree holds the ring. */
  paintedId: string | null;
  /** Cards per line of this section, as measured off its painted row (`useShelfGrids`). */
  columns: number;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  registerCard: (id: string) => (element: HTMLElement | null) => void;
  onActivate: (sectionIndex: number, index: number) => void;
  band: {
    entries: readonly TvHomeCard[];
    index: number;
    onCycle: (direction: -1 | 1) => void;
  };
}

const rowProps = (props: SectionNodeProps): Omit<SectionNodeProps, 'band'> => {
  const { section, sectionIndex, paintedId, columns, registerGrid, registerCard, onActivate } =
    props;
  return { section, sectionIndex, paintedId, columns, registerGrid, registerCard, onActivate };
};

export function SectionNode(props: SectionNodeProps): ReactElement | null {
  const { section, sectionIndex, paintedId, registerCard, onActivate } = props;
  const { band } = props;

  if (section.kind === 'band') {
    const card = section.cards[0];
    if (card === undefined) return null;
    return (
      <ContinueBand
        section={section}
        card={card}
        index={band.index}
        count={band.entries.length}
        focused={paintedId === card.id}
        registerCard={registerCard}
        onActivate={() => {
          onActivate(sectionIndex, 0);
        }}
        onCycle={band.onCycle}
      />
    );
  }

  if (section.kind === 'episode') return <EpisodeRow {...rowProps(props)} />;
  return <ShelfSection {...rowProps(props)} />;
}
