import type { ReactElement } from 'react';
import { dimmedIds } from './line';
import { SectionShell } from './SectionShell';
import { TvHomeTile } from './TvHomeTile';
import type { TvHomeSection } from './types';

/**
 * One poster section of the home: its heading, the search's own line when it has one, and the
 * carousel row.
 *
 * Since the 10-foot carousel the row is **one line per section** that scrolls sideways: the row
 * container is registered by section **id** (the ring measures the line off it) and each tile
 * registers itself by card id. The component decides one thing — which tiles share the focused
 * poster's line and step back to 0.72, which is every sibling of a one-line row — and `onActivate`
 * is the page's "open the card at this position", the same call for a click and for OK.
 */
export interface ShelfSectionProps {
  section: TvHomeSection;
  sectionIndex: number;
  focusedId: string | null;
  /** Cards per line of this section, as measured off its painted row (`useShelfGrids`). */
  columns: number;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  registerCard: (id: string) => (element: HTMLElement | null) => void;
  onActivate: (sectionIndex: number, index: number) => void;
}

export function ShelfSection(props: ShelfSectionProps): ReactElement {
  const { section, sectionIndex, focusedId, columns, registerGrid, registerCard, onActivate } =
    props;
  const dimmed = dimmedIds(section.cards, focusedId, columns);

  return (
    <SectionShell
      section={section}
      className="tv-home-section"
      rowClassName="tv-poster-row"
      arrows={section.id !== 'search'}
      registerGrid={registerGrid}
    >
      {section.cards.map((card, index) => (
        <TvHomeTile
          key={card.id}
          card={card}
          focused={focusedId === card.id}
          dimmed={dimmed.has(card.id)}
          register={registerCard(card.id)}
          onActivate={() => {
            onActivate(sectionIndex, index);
          }}
        />
      ))}
    </SectionShell>
  );
}
