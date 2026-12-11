import type { ReactElement } from 'react';
import { EpisodeTile } from './EpisodeTile';
import { dimmedIds } from './line';
import { SectionShell } from './SectionShell';
import type { TvHomeSection } from './types';

/**
 * «Lançando recentemente» as a carousel of **episode** cards.
 *
 * Same row, same ring, same horizontal pass as the poster shelf: what changes is the card, which is
 * a 16:9 still with the episode's own code and title instead of a vertical poster of the series. The
 * heading's status line (a search never lands here, but the section shape allows one) stays above
 * the row.
 */
export interface EpisodeRowProps {
  section: TvHomeSection;
  sectionIndex: number;
  /** The card painted as selected, or `null` while another subtree holds the ring. */
  paintedId: string | null;
  columns: number;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  registerCard: (id: string) => (element: HTMLElement | null) => void;
  onActivate: (sectionIndex: number, index: number) => void;
}

export function EpisodeRow(props: EpisodeRowProps): ReactElement {
  const { section, sectionIndex, paintedId, columns, registerGrid, registerCard, onActivate } =
    props;
  const dimmed = dimmedIds(section.cards, paintedId, columns);

  return (
    <SectionShell
      section={section}
      className="tv-home-section tv-home-episodes"
      rowClassName="tv-episode-row"
      arrows
      registerGrid={registerGrid}
    >
      {section.cards.map((card, index) => (
        <EpisodeTile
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
