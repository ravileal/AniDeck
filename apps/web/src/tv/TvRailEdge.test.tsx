import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { TvRailEdge } from './TvRailEdge';
import { useTvStage } from './tvStage';
import { TvStageProvider } from './tvStageProvider';

/**
 * The rail's left edge on the detail screens: `←` inside the facts column is the rail's, the rest of
 * the screen keeps its arrows, and `→` on a rail item gives the focus back to the painted card
 * (reaching the rail must never be a one-way trip).
 */

/** A button that asks the stage for the ring back, standing in for the rail's `→`. */
function RailBack(): ReactElement {
  const stage = useTvStage();
  return (
    <button type="button" data-testid="rail-arrow" onClick={() => stage.leaveRail()}>
      →
    </button>
  );
}

const renderEdge = (): void => {
  render(
    <MemoryRouter>
      <TvStageProvider>
        <section data-tv-series>
          <div className="tv-series-chips">
            <button type="button" data-tv-card data-card-id="situation:monitor" data-focused="true">
              Monitorando
            </button>
          </div>
          <ul data-tv-shelf>
            <li>
              <button type="button" data-tv-card data-card-id="4:5">
                Episódio
              </button>
            </li>
          </ul>
          <TvRailEdge />
          <RailBack />
        </section>
      </TvStageProvider>
    </MemoryRouter>,
  );
};

afterEach(cleanup);

describe('TvRailEdge', () => {
  it('hands a ← from the facts column to the rail, and leaves the season its own arrows', () => {
    renderEdge();
    const chip = screen.getByText('Monitorando');
    const episode = screen.getByText('Episódio');

    expect(fireEvent.keyDown(chip, { key: 'ArrowLeft' })).toBe(false);
    expect(fireEvent.keyDown(episode, { key: 'ArrowLeft' })).toBe(true);
  });

  it('gives the focus back to the card the ring paints when the rail returns', () => {
    renderEdge();
    const chip = screen.getByText('Monitorando');
    expect(document.activeElement).not.toBe(chip);

    fireEvent.click(screen.getByTestId('rail-arrow'));
    expect(document.activeElement).toBe(chip);
  });

  it('ignores a press made inside the rail itself, which owns its own items', () => {
    renderEdge();
    const item = document.createElement('button');
    item.setAttribute('type', 'button');
    const rail = document.createElement('aside');
    rail.setAttribute('data-tv-rail', '');
    rail.appendChild(item);
    document.body.appendChild(rail);

    expect(fireEvent.keyDown(item, { key: 'ArrowLeft' })).toBe(true);
    rail.remove();
  });
});
