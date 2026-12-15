import type { ReactElement } from 'react';
import { dimmedIds } from './line';
import { SectionShell } from './SectionShell';
import { TvHomeTile } from './TvHomeTile';
import type { TvHomeSection } from './types';

/**
 * One poster section of the home: its heading, the search's own line when it has one, and a
 * **vertical grid** of posters.
 *
 * «Biblioteca» is the wall the viewer scrolls down, not a carousel: several lines of posters, the
 * page owns the vertical scroll and the ring's ↑/↓ walks it line by line. There are no untilable
 * arrows and no horizontal scroll here — a wall that happens to fit the screen is simply whole.
 * The grid container is registered by section **id** (the ring measures its line width off it) and
 * each tile registers itself by card id. The component decides one thing — which tiles share the
 * focused poster's line and step back to 0.72 — and `onActivate` is the page's "open the card at
 * this position", the same call for a click and for OK.
 */
export interface ShelfSectionProps {
  section: TvHomeSection;
  sectionIndex: number;
  /** The card painted as selected, or `null` while another subtree holds the ring. */
  paintedId: string | null;
  /** Cards per line of this section, as measured off its painted row (`useShelfGrids`). */
  columns: number;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  registerCard: (id: string) => (element: HTMLElement | null) => void;
  onActivate: (sectionIndex: number, index: number) => void;
}

export function ShelfSection(props: ShelfSectionProps): ReactElement {
  const { section, sectionIndex, paintedId, columns, registerGrid, registerCard, onActivate } =
    props;
  const dimmed = dimmedIds(section.cards, paintedId, columns);

  return (
    <SectionShell
      section={section}
      className="tv-home-section"
      rowClassName="tv-poster-row"
      layout="grid"
      arrows={false}
      registerGrid={registerGrid}
    >
      {section.cards.map((card, index) => (
        <TvHomeTile
          key={card.id}
          card={card}
          focused={paintedId === card.id}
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
