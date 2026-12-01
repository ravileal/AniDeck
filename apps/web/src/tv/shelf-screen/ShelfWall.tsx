import type { ReactElement } from 'react';
import { TvHomeTile } from './TvHomeTile';
import type { TvHomeSection } from './types';

/**
 * The wall: every section the page is showing, in order, each one a poster grid.
 *
 * The grid container is what the ring measures (`grid-template-columns`), so it is registered by
 * section **id** — a section inserted above never moves the key — and each tile registers itself by
 * card id. The component decides nothing: `onActivate` is the page's "open the card at this
 * position", which is the same call for a click and for OK.
 */
export interface ShelfWallProps {
  view: readonly TvHomeSection[];
  focusedId: string | null;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  registerCard: (id: string) => (element: HTMLElement | null) => void;
  onActivate: (sectionIndex: number, index: number) => void;
}

export function ShelfWall(props: ShelfWallProps): ReactElement {
  const { view, focusedId, registerGrid, registerCard, onActivate } = props;

  return (
    <>
      {view.map((section, sectionIndex) => (
        <section
          className="tv-home-section"
          aria-label={section.title}
          id={`tv-section-${section.id}`}
          key={section.id}
          data-section={section.id}
        >
          <h2 className="tv-home-heading">{section.title}</h2>
          {/* The search's own line (T66 §2): «Buscando…», the failure, «Nenhum resultado». It sits
              under the heading and above the wall, which is where the viewer looks for an answer. */}
          {section.note === undefined ? null : (
            <p className="tv-home-status" role="status" data-tv-search-status>
              {section.note}
            </p>
          )}
          <div className="tv-home-grid" data-tv-grid ref={registerGrid(section.id)}>
            {section.cards.map((card, index) => (
              <TvHomeTile
                key={card.id}
                card={card}
                focused={focusedId === card.id}
                register={registerCard(card.id)}
                onActivate={() => {
                  onActivate(sectionIndex, index);
                }}
              />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
