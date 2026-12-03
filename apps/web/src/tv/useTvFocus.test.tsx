import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TV_BACK_KEY_CODE,
  axisForKey,
  clampScroll,
  columnOf,
  lineOf,
  measureColumns,
  moveInColumns,
  moveOnStopMap,
  moveVertically,
  nearestInBand,
  nextInRing,
  ringIndex,
  tvActionFor,
  useTvFocus,
} from './useTvFocus';
import type { BandCandidate, StopBox, TvFocus, TvStopMap } from './useTvFocus';

/**
 * T37/F2 acceptance for the focus engine.
 *
 * The ring is where a 10-foot UI actually breaks: not in the first card, but in the wrap (the stop
 * that does not exist), in the column count (a layout measured at 1920 does not answer at 1280) and
 * in the back key (which arrives as `keyCode 461` and no `key` at all). Every one of those is a
 * pure function here, so each is asserted directly; the hook is then walked through a real render,
 * checking `document.activeElement` — the only evidence a remote user's focus moved.
 */

const ARROWS = ['ArrowLeft', 'ArrowRight'] as const;

const focus = (row: number, index: number): TvFocus => ({ row, index });

/** A shelf screen with the app's markup shape: one track per shelf, one button per card. */
function Harness({
  rows,
  rowIds,
  columns,
  onActivate,
  onBack,
}: {
  rows: readonly number[];
  /** Shelf identities, so a prepended shelf is a new element (the page keys shelves by id). */
  rowIds?: readonly string[];
  columns?: number | ((row: number) => number);
  onActivate?: (target: TvFocus) => void;
  onBack?: () => void;
}): ReactElement {
  const ring = useTvFocus({ rows, columns, onActivate, onBack });

  return (
    <div>
      {rows.map((count, row) => (
        <div key={rowIds?.[row] ?? row} data-tv-shelf data-testid={`shelf-${row}`}>
          {Array.from({ length: count }, (_unused, index) => (
            <button
              key={index}
              type="button"
              tabIndex={-1}
              data-tv-card
              data-testid={`card-${row}-${index}`}
              data-focused={ring.isFocused(row, index) ? 'true' : 'false'}
              ref={ring.registerCard(row, index)}
            >
              {`${row}:${index}`}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

const cardAt = (row: number, index: number): HTMLElement =>
  screen.getByTestId(`card-${row}-${index}`);

const press = (key: string, keyCode?: number): void => {
  fireEvent.keyDown(window, keyCode === undefined ? { key } : { key, keyCode });
};

afterEach(() => {
  cleanup();
});

describe('nextInRing', () => {
  const items = ['a', 'b', 'c'];

  it('walks forward and wraps from the last card to the first', () => {
    expect(nextInRing(items, 0, 'ArrowRight')).toBe(1);
    expect(nextInRing(items, 1, 'ArrowRight')).toBe(2);
    expect(nextInRing(items, 2, 'ArrowRight')).toBe(0);
  });

  it('walks backward and wraps from the first card to the last', () => {
    expect(nextInRing(items, 2, 'ArrowLeft')).toBe(1);
    expect(nextInRing(items, 0, 'ArrowLeft')).toBe(2);
  });

  it('re-enters at the near end when the line shrank under the focus', () => {
    expect(nextInRing(items, 7, 'ArrowRight')).toBe(0);
    expect(nextInRing(items, 7, 'ArrowLeft')).toBe(2);
  });

  it('has no stop on an empty line', () => {
    expect(nextInRing([], 0, 'ArrowRight')).toBeNull();
    expect(ringIndex(0, 0, 'ArrowLeft')).toBeNull();
  });
});

describe('columnOf / lineOf', () => {
  it('reads the column in a one-column layout (a phone, 390px)', () => {
    const columns = 1;
    expect([0, 1, 2, 3].map((index) => columnOf(index, columns))).toEqual([0, 0, 0, 0]);
    expect([0, 1, 2, 3].map((index) => lineOf(index, columns))).toEqual([0, 1, 2, 3]);
  });

  it('reads the column in a four-column layout (1280×720)', () => {
    const columns = 4;
    expect([0, 1, 2, 3, 4, 5].map((index) => columnOf(index, columns))).toEqual([0, 1, 2, 3, 0, 1]);
    expect([0, 3, 4, 7].map((index) => lineOf(index, columns))).toEqual([0, 0, 1, 1]);
  });

  it('reads the column in a six-column layout (1920×1080)', () => {
    const columns = 6;
    expect([0, 5, 6, 7, 12].map((index) => columnOf(index, columns))).toEqual([0, 5, 0, 1, 0]);
    expect([0, 5, 6, 12].map((index) => lineOf(index, columns))).toEqual([0, 0, 1, 2]);
  });

  it('never divides by zero when the layout has no measured width yet', () => {
    expect(columnOf(3, 0)).toBe(0);
    expect(lineOf(3, 0)).toBe(3);
    expect(columnOf(3, Number.NaN)).toBe(0);
  });
});

describe('moveVertically', () => {
  it('does not leave the grid when ↑ is pressed on the first line', () => {
    expect(moveVertically(focus(0, 0), 'ArrowUp', [6, 6], 6)).toBeNull();
    expect(moveVertically(focus(0, 3), 'ArrowUp', [6, 6], 6)).toBeNull();
  });

  it('does not leave the grid when ↓ is pressed on the last card of the last shelf', () => {
    expect(moveVertically(focus(1, 5), 'ArrowDown', [6, 6], 6)).toBeNull();
  });

  it('moves between shelves keeping the column at six columns', () => {
    expect(moveVertically(focus(0, 2), 'ArrowDown', [6, 6], 6)).toEqual(focus(1, 2));
    expect(moveVertically(focus(1, 2), 'ArrowUp', [6, 6], 6)).toEqual(focus(0, 2));
  });

  it('keeps the column at four columns', () => {
    expect(moveVertically(focus(0, 3), 'ArrowDown', [4, 4], 4)).toEqual(focus(1, 3));
    expect(moveVertically(focus(1, 1), 'ArrowUp', [4, 4], 4)).toEqual(focus(0, 1));
  });

  it('walks the second line of a wrapping shelf at four columns before changing shelf', () => {
    // Eight cards at four columns are two lines: ↓ from the first line lands on the second, and
    // only the next ↓ leaves the shelf.
    expect(moveVertically(focus(0, 3), 'ArrowDown', [8, 8], 4)).toEqual(focus(0, 7));
    expect(moveVertically(focus(0, 7), 'ArrowDown', [8, 8], 4)).toEqual(focus(1, 7));
  });

  it('clamps into the shorter shelf instead of hanging past its end', () => {
    expect(moveVertically(focus(0, 5), 'ArrowDown', [6, 2], 6)).toEqual(focus(1, 1));
  });

  it('walks the line inside a wrapping shelf before changing shelf (one column)', () => {
    // Five cards in a single-column layout are five lines: ↓ goes down one card at a time.
    expect(moveVertically(focus(0, 0), 'ArrowDown', [5, 5], 1)).toEqual(focus(0, 1));
    expect(moveVertically(focus(0, 1), 'ArrowUp', [5, 5], 1)).toEqual(focus(0, 0));
  });

  it('changes shelf on a horizontally scrolled line, where all cards share one line', () => {
    // Measured six columns for a twelve-card shelf: the layout is one line, so ↓ is a shelf change.
    expect(moveVertically(focus(0, 9), 'ArrowDown', [12, 12], 12)).toEqual(focus(1, 9));
  });
});

describe('clampScroll', () => {
  it('leaves the scroll alone while the focused card is already visible', () => {
    expect(
      clampScroll({
        current: 344,
        itemStart: 344 + 100,
        itemSize: 320,
        viewport: 1000,
        maxScroll: 2000,
      }),
    ).toBe(344);
  });

  it('scrolls right just enough to bring a card past the edge into view', () => {
    expect(
      clampScroll({ current: 0, itemStart: 1200, itemSize: 320, viewport: 1000, maxScroll: 3000 }),
    ).toBe(520);
  });

  it('scrolls left when the card is behind the current offset', () => {
    expect(
      clampScroll({ current: 688, itemStart: 344, itemSize: 320, viewport: 1000, maxScroll: 3000 }),
    ).toBe(344);
  });

  it('never scrolls past the end of the track', () => {
    // The card sits past the ceiling: the landing the edges ask for is cut at `maxScroll`.
    expect(
      clampScroll({ current: 0, itemStart: 1800, itemSize: 320, viewport: 1000, maxScroll: 1000 }),
    ).toBe(1000);
    expect(
      clampScroll({ current: 0, itemStart: 1800, itemSize: 320, viewport: 1000, maxScroll: -20 }),
    ).toBe(0);
  });

  it('keeps the track’s safe margin instead of scrolling it away (inset)', () => {
    // `offsetLeft` includes the 48px padding; without the inset the first card lands flush on the
    // panel edge and the 1.04 ring spills outside the viewport.
    expect(
      clampScroll({
        current: 0,
        itemStart: 48,
        itemSize: 320,
        viewport: 1920,
        maxScroll: 8000,
        inset: 48,
      }),
    ).toBe(0);
    expect(
      clampScroll({
        current: 344,
        itemStart: 48,
        itemSize: 320,
        viewport: 1920,
        maxScroll: 8000,
        inset: 48,
      }),
    ).toBe(0);
  });

  it('leaves the same gap on the right when a card is reached going forward', () => {
    expect(
      clampScroll({
        current: 0,
        itemStart: 1768,
        itemSize: 320,
        viewport: 1920,
        maxScroll: 8000,
        inset: 48,
      }),
    ).toBe(216);
  });
});

describe('measureColumns', () => {
  const card = (top: number, offsetTop?: number): Element =>
    ({
      offsetTop,
      getBoundingClientRect: () => ({ top }),
    }) as unknown as Element;

  it('counts the cards that share the first visual line', () => {
    expect(measureColumns([card(0), card(0), card(0), card(200), card(200)])).toBe(3);
  });

  it('treats a single horizontally scrolled line as one line of every card', () => {
    expect(measureColumns([card(0), card(0), card(0), card(0)])).toBe(4);
  });

  it('measures the layout offset, so the scaled focused card does not skew the count', () => {
    // The focused card is drawn at scale(1.04): its rect sits ~4px above its neighbours, while its
    // layout offset is the line's. Measuring the rect would answer "one column" here.
    const scaled = card(-4, 0);
    const plain = [card(0, 0), card(0, 0), card(0, 0)];
    expect(measureColumns([scaled, ...plain])).toBe(4);
  });

  it('falls back to one column before anything is painted', () => {
    expect(measureColumns([])).toBe(1);
  });
});

describe('tvActionFor', () => {
  it('owns the four arrows, OK and Escape', () => {
    for (const key of ARROWS) expect(tvActionFor({ key })).toBe(key);
    expect(tvActionFor({ key: 'ArrowUp' })).toBe('ArrowUp');
    expect(tvActionFor({ key: 'ArrowDown' })).toBe('ArrowDown');
    expect(tvActionFor({ key: 'Enter' })).toBe('activate');
    expect(tvActionFor({ key: 'Escape' })).toBe('back');
  });

  it('reads the webOS back key by its keyCode, where no key name arrives', () => {
    expect(TV_BACK_KEY_CODE).toBe(461);
    expect(tvActionFor({ key: 'Unidentified', keyCode: 461 })).toBe('back');
  });

  it('ignores a key the ring does not own', () => {
    expect(tvActionFor({ key: 'a', keyCode: 65 })).toBeNull();
    expect(tvActionFor({ key: 'Tab', keyCode: 9 })).toBeNull();
    expect(tvActionFor({ key: 'VolumeUp', keyCode: 175 })).toBeNull();
  });
});

describe('useTvFocus', () => {
  it('focuses the first card on mount, without a click', () => {
    render(<Harness rows={[3, 3]} columns={3} />);

    expect(document.activeElement).toBe(cardAt(0, 0));
    expect(cardAt(0, 0).getAttribute('data-focused')).toBe('true');
    expect(cardAt(0, 1).getAttribute('data-focused')).toBe('false');
  });

  it('walks a whole turn of the ring and wraps back to the first card', () => {
    render(<Harness rows={[4]} columns={4} />);

    // N+1 presses: the wrap is the stop that goes missing when the ring is off by one.
    for (const index of [1, 2, 3, 0]) {
      press('ArrowRight');
      expect(document.activeElement).toBe(cardAt(0, index));
    }
    press('ArrowLeft');
    expect(document.activeElement).toBe(cardAt(0, 3));
  });

  it('changes shelf with ↓ and keeps the column, then ↑ climbs back', () => {
    render(<Harness rows={[4, 4]} columns={4} />);

    press('ArrowRight');
    press('ArrowRight');
    expect(document.activeElement).toBe(cardAt(0, 2));

    press('ArrowDown');
    expect(document.activeElement).toBe(cardAt(1, 2));
    expect(cardAt(1, 2).getAttribute('data-focused')).toBe('true');
    expect(cardAt(0, 2).getAttribute('data-focused')).toBe('false');

    press('ArrowUp');
    expect(document.activeElement).toBe(cardAt(0, 2));
  });

  it('stays put on ↑ in the first line of the first shelf', () => {
    render(<Harness rows={[4, 4]} columns={4} />);

    press('ArrowUp');
    expect(document.activeElement).toBe(cardAt(0, 0));
  });

  it('changes shelf on a measured single line (the real horizontally scrolled shelf)', () => {
    // No `columns` override: jsdom puts every card on the same `top`, which is exactly what the
    // engine reads as "this shelf is one line" — the shelf the page actually renders.
    render(<Harness rows={[7, 7]} />);

    for (let index = 1; index <= 6; index += 1) press('ArrowRight');
    expect(document.activeElement).toBe(cardAt(0, 6));

    press('ArrowDown');
    expect(document.activeElement).toBe(cardAt(1, 6));
  });

  it('calls onActivate on OK and leaves the focus where it was', () => {
    const onActivate = vi.fn();
    render(<Harness rows={[3]} columns={3} onActivate={onActivate} />);

    press('ArrowRight');
    press('Enter');

    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledWith(focus(0, 1));
    expect(document.activeElement).toBe(cardAt(0, 1));
  });

  it('climbs a level on Escape and on keyCode 461', () => {
    const onBack = vi.fn();
    render(<Harness rows={[2]} columns={2} onBack={onBack} />);

    press('Escape');
    press('Unidentified', TV_BACK_KEY_CODE);

    expect(onBack).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(cardAt(0, 0));
  });

  it('does nothing at all on a key it does not own', () => {
    const onActivate = vi.fn();
    const onBack = vi.fn();
    render(<Harness rows={[3]} columns={3} onActivate={onActivate} onBack={onBack} />);

    press('a', 65);
    press('Tab', 9);
    press('VolumeUp', 175);

    expect(document.activeElement).toBe(cardAt(0, 0));
    expect(onActivate).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('ignores the keys while a text field has them', () => {
    render(
      <div>
        <input aria-label="busca" />
        <Harness rows={[2]} columns={2} />
      </div>,
    );

    const field = screen.getByLabelText('busca');
    field.focus();
    fireEvent.keyDown(field, { key: 'ArrowRight' });

    expect(document.activeElement).toBe(field);
  });

  it('keeps the DOM focus on the ring when a shelf appears above it', () => {
    // `/tv` is live: "Na fila" shows up after the library already painted, and everything below it
    // moves down one row. The ring must stay on the same *stop* and take the DOM focus with it,
    // otherwise the accent border and `document.activeElement` point at two different cards.
    const { rerender } = render(<Harness rows={[2]} rowIds={['library']} columns={2} />);
    press('ArrowRight');
    const before = cardAt(0, 1);
    expect(document.activeElement).toBe(before);

    rerender(<Harness rows={[2, 2]} rowIds={['queue', 'library']} columns={2} />);

    expect(cardAt(0, 1)).not.toBe(before);
    expect(document.activeElement).toBe(cardAt(0, 1));
    expect(cardAt(0, 1).getAttribute('data-focused')).toBe('true');
  });

  it('takes the focus back when the browser drops it after a history navigation', () => {
    // Chromium re-applies its own idea of the focus once the document from `history.back()` is up.
    // The ring paints the right card, so the only symptom is `activeElement` sliding to the body.
    vi.useFakeTimers();
    try {
      render(<Harness rows={[3]} columns={3} />);
      expect(document.activeElement).toBe(cardAt(0, 0));

      (document.activeElement as HTMLElement).blur();
      expect(document.activeElement).not.toBe(cardAt(0, 0));

      act(() => {
        vi.advanceTimersByTime(250);
      });

      expect(document.activeElement).toBe(cardAt(0, 0));
      expect(cardAt(0, 0).getAttribute('data-focused')).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('pulls the focus back to a live stop when the focused shelf shrinks', () => {
    const { rerender } = render(<Harness rows={[3]} columns={3} />);
    press('ArrowRight');
    press('ArrowRight');
    expect(document.activeElement).toBe(cardAt(0, 2));

    // The third download finished and its row left the shelf.
    rerender(<Harness rows={[2]} columns={2} />);

    expect(document.activeElement).toBe(cardAt(0, 1));
    expect(cardAt(0, 1).getAttribute('data-focused')).toBe('true');
  });
});

/* ========================================================================== */
/* T37/F5 — the two-column series screen                                      */
/* ========================================================================== */

const COLUMN_AXES = ['horizontal', 'vertical'] as const;

/** `/tv/series/:id`'s shape: a chips row on the left, a vertical list of episodes on the right. */
function ColumnsHarness({
  rows,
  initial = null,
  onActivate,
  onBack,
}: {
  rows: readonly number[];
  initial?: TvFocus | null;
  onActivate?: (target: TvFocus) => void;
  onBack?: () => void;
}): ReactElement {
  const ring = useTvFocus({
    rows,
    layout: 'columns',
    axes: COLUMN_AXES,
    initial,
    onActivate,
    onBack,
  });

  return (
    <div>
      {/* A stand-in for a row's own control: pressing it is the viewer taking the screen. */}
      <button type="button" data-testid="claim" onClick={() => ring.claim()}>
        claim
      </button>
      {rows.map((count, row) => (
        <div key={row} data-testid={`column-${row}`}>
          {Array.from({ length: count }, (_unused, index) => (
            <button
              key={index}
              type="button"
              tabIndex={-1}
              data-tv-card
              data-testid={`card-${row}-${index}`}
              data-focused={ring.isFocused(row, index) ? 'true' : 'false'}
              ref={ring.registerCard(row, index)}
            >
              {`${row}:${index}`}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

describe('axisForKey', () => {
  it('splits the arrows into the two axes, and owns nothing else', () => {
    expect(axisForKey('ArrowLeft')).toBe('horizontal');
    expect(axisForKey('ArrowRight')).toBe('horizontal');
    expect(axisForKey('ArrowUp')).toBe('vertical');
    expect(axisForKey('ArrowDown')).toBe('vertical');
    expect(axisForKey('activate')).toBeNull();
    expect(axisForKey('back')).toBeNull();
  });
});

describe('moveInColumns', () => {
  const rows = [4, 6];

  it('walks the vertical list up and down without wrapping', () => {
    expect(moveInColumns(focus(1, 1), 'ArrowDown', rows, [...COLUMN_AXES])).toEqual(focus(1, 2));
    expect(moveInColumns(focus(1, 1), 'ArrowUp', rows, [...COLUMN_AXES])).toEqual(focus(1, 0));
    // The end of the season is the end of the list.
    expect(moveInColumns(focus(1, 5), 'ArrowDown', rows, [...COLUMN_AXES])).toBeNull();
    expect(moveInColumns(focus(1, 0), 'ArrowUp', rows, [...COLUMN_AXES])).toBeNull();
  });

  it('changes column on the key of the other axis, clamped to the target', () => {
    expect(moveInColumns(focus(1, 2), 'ArrowLeft', rows, [...COLUMN_AXES])).toEqual(focus(0, 2));
    expect(moveInColumns(focus(1, 5), 'ArrowLeft', rows, [...COLUMN_AXES])).toEqual(focus(0, 3));
    // Nothing to the right of the episode list.
    expect(moveInColumns(focus(1, 2), 'ArrowRight', rows, [...COLUMN_AXES])).toBeNull();
  });

  it('walks the chips row sideways and leaves it from the last chip', () => {
    expect(moveInColumns(focus(0, 0), 'ArrowRight', rows, [...COLUMN_AXES])).toEqual(focus(0, 1));
    // → from the last chip is how the viewer gets back to the episodes (same depth, clamped).
    expect(moveInColumns(focus(0, 3), 'ArrowRight', rows, [...COLUMN_AXES])).toEqual(focus(1, 3));
    // ← from the first chip has nowhere to go, so it stays put.
    expect(moveInColumns(focus(0, 0), 'ArrowLeft', rows, [...COLUMN_AXES])).toBeNull();
    // ↑/↓ on the chips row changes column too.
    expect(moveInColumns(focus(0, 1), 'ArrowDown', rows, [...COLUMN_AXES])).toEqual(focus(1, 1));
  });

  it('comes back to the index each column was left on', () => {
    const remembered = new Map<number, number>([
      [0, 3],
      [1, 4],
    ]);
    expect(moveInColumns(focus(1, 0), 'ArrowLeft', rows, [...COLUMN_AXES], remembered)).toEqual(
      focus(0, 3),
    );
    expect(moveInColumns(focus(0, 0), 'ArrowDown', rows, [...COLUMN_AXES], remembered)).toEqual(
      focus(1, 4),
    );
  });

  it('answers nothing for an empty column', () => {
    expect(moveInColumns(focus(1, 0), 'ArrowDown', [4, 0], [...COLUMN_AXES])).toBeNull();
    // Walking off the chips row into a column that holds nothing is the same "stay put".
    expect(moveInColumns(focus(0, 3), 'ArrowRight', [4, 0], [...COLUMN_AXES])).toBeNull();
  });
});

describe('moveOnStopMap — the explicit stop order of the series screen (T46 §1)', () => {
  const map = [
    { axis: 'horizontal' as const, count: 1, down: 1 },
    { axis: 'horizontal' as const, count: 4, up: 0, down: 2, right: 3 },
    { axis: 'horizontal' as const, count: 1, up: 1, down: 3 },
    { axis: 'vertical' as const, count: 5, left: 1 },
  ];

  it('never lands on the removal row when ← leaves the season', () => {
    // The season is deeper than the chips: the old clamp walked straight onto "Remover da
    // biblioteca". The map's `left` is the chips row, so the answer is the last chip.
    expect(moveOnStopMap(focus(3, 4), 'ArrowLeft', map)).toEqual(focus(1, 3));
    expect(moveOnStopMap(focus(3, 0), 'ArrowLeft', map)).toEqual(focus(1, 0));
  });

  it('reaches removal with ↓ from the first line, and ↑ returns to that line', () => {
    expect(moveOnStopMap(focus(1, 2), 'ArrowDown', map)).toEqual(focus(2, 0));
    expect(moveOnStopMap(focus(2, 0), 'ArrowUp', map)).toEqual(focus(1, 0));

    // The row the viewer left is remembered, so ↑ comes back to the chip they were on.
    const remembered = new Map<number, number>([[1, 2]]);
    expect(moveOnStopMap(focus(2, 0), 'ArrowUp', map, { remembered })).toEqual(focus(1, 2));
    // Never an episode's `Excluir` stop: the answer is row 1, not the season at row 3.
    expect(moveOnStopMap(focus(2, 0), 'ArrowUp', map)?.row).toBe(1);
  });

  it('walks the first line and the season, clamping where the map declares no neighbour', () => {
    expect(moveOnStopMap(focus(1, 0), 'ArrowRight', map)).toEqual(focus(1, 1));
    // The map declares the season to the right of the last chip, at the same depth.
    expect(moveOnStopMap(focus(1, 3), 'ArrowRight', map)).toEqual(focus(3, 3));
    expect(moveOnStopMap(focus(3, 4), 'ArrowDown', map)).toBeNull();
    expect(moveOnStopMap(focus(1, 0), 'ArrowLeft', map)).toBeNull();
  });

  it('does not invent a neighbour the map did not declare', () => {
    // → from an episode is the row's own action, which the screen intercepts: the map says nothing.
    expect(moveOnStopMap(focus(3, 2), 'ArrowRight', map)).toBeNull();
    // ↑ from the back arrow is the top of the screen.
    expect(moveOnStopMap(focus(0, 0), 'ArrowUp', map)).toBeNull();
    // ↓ from back is the first line, as the map declares.
    expect(moveOnStopMap(focus(0, 0), 'ArrowDown', map)).toEqual(focus(1, 0));
  });
});

describe('useTvFocus — columns layout', () => {
  /**
   * T83 §3: the ring follows the screen's "on deck" stop until the viewer takes the screen. A press
   * on a row's own control moves nothing — and it is still an interaction: without it the season read
   * that follows a removal carried the ring to another episode 375 ms after the press (measured on
   * the TV, 2 of 6 removals).
   */
  it('stops following `initial` once the viewer pressed a control', () => {
    const { rerender } = render(<ColumnsHarness rows={[4, 6]} initial={focus(1, 1)} />);
    expect(document.activeElement).toBe(cardAt(1, 1));

    // Before any press: the screen's idea of the on-deck episode still moves the ring.
    rerender(<ColumnsHarness rows={[4, 6]} initial={focus(1, 0)} />);
    expect(document.activeElement).toBe(cardAt(1, 0));
    rerender(<ColumnsHarness rows={[4, 6]} initial={focus(1, 1)} />);
    expect(document.activeElement).toBe(cardAt(1, 1));

    fireEvent.click(screen.getByTestId('claim'));
    // The on-deck episode changed under the viewer: the ring is theirs and stays where it is.
    rerender(<ColumnsHarness rows={[4, 6]} initial={focus(1, 0)} />);
    expect(document.activeElement).toBe(cardAt(1, 1));
  });

  it('falls back to the first stop of the first column when the screen names none', () => {
    render(<ColumnsHarness rows={[4, 6]} />);
    expect(document.activeElement).toBe(cardAt(0, 0));
    // ↓ on the chips row changes column: the neighbour is the episode list.
    press('ArrowDown');
    expect(document.activeElement).toBe(cardAt(1, 0));
  });

  it('opens where the screen asked and walks the list with ↑↓', () => {
    render(<ColumnsHarness rows={[4, 6]} initial={focus(1, 2)} />);
    expect(document.activeElement).toBe(cardAt(1, 2));

    press('ArrowDown');
    expect(document.activeElement).toBe(cardAt(1, 3));
    press('ArrowUp');
    press('ArrowUp');
    expect(document.activeElement).toBe(cardAt(1, 1));
  });

  it('moves to the chips with ← and back to the same episode with →', () => {
    render(<ColumnsHarness rows={[4, 6]} initial={focus(1, 2)} />);
    expect(document.activeElement).toBe(cardAt(1, 2));

    press('ArrowLeft');
    expect(document.activeElement).toBe(cardAt(0, 2));

    press('ArrowRight');
    expect(document.activeElement).toBe(cardAt(0, 3));

    // → from the last chip returns to the list, at the episode it was left on.
    press('ArrowRight');
    expect(document.activeElement).toBe(cardAt(1, 2));
  });

  it('activates the stop under the ring and climbs out on 461', () => {
    const onActivate = vi.fn();
    const onBack = vi.fn();
    render(
      <ColumnsHarness
        rows={[4, 6]}
        initial={focus(1, 2)}
        onActivate={onActivate}
        onBack={onBack}
      />,
    );

    press('ArrowDown');
    press('Enter');
    expect(onActivate).toHaveBeenCalledWith(focus(1, 3));

    press('Unidentified', TV_BACK_KEY_CODE);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

/* ========================================================================== */
/* T40 §1 — a pointer is a stop, and a press before the rows is not lost       */
/* ========================================================================== */

/** A screen whose ring can be moved by its own code, the way a click moves it. */
function PointerHarness({ rows }: { rows: readonly number[] }): ReactElement {
  const ring = useTvFocus({ rows });

  return (
    <div>
      <button type="button" data-testid="pointer" onClick={() => ring.focusOn(0, 1)}>
        pointer
      </button>
      <div data-tv-shelf>
        {Array.from({ length: rows[0] ?? 0 }, (_unused, index) => (
          <button
            key={index}
            type="button"
            tabIndex={-1}
            data-tv-card
            data-testid={`card-0-${index}`}
            data-focused={ring.isFocused(0, index) ? 'true' : 'false'}
            ref={ring.registerCard(0, index)}
          >
            {index}
          </button>
        ))}
      </div>
    </div>
  );
}

describe('useTvFocus — the pointer and the presses of a screen still loading (T40 §1)', () => {
  it('moves the ring to the stop the pointer picked', () => {
    render(<PointerHarness rows={[3]} />);
    expect(document.activeElement).toBe(screen.getByTestId('card-0-0'));

    fireEvent.click(screen.getByTestId('pointer'));

    expect(screen.getByTestId('card-0-1').getAttribute('data-focused')).toBe('true');
    expect(document.activeElement).toBe(screen.getByTestId('card-0-1'));
  });

  it('keeps the presses made before any row exists and applies them in order', () => {
    const onActivate = vi.fn();
    const { rerender } = render(<ColumnsHarness rows={[0, 0, 0]} onActivate={onActivate} />);
    // No stop at all: the ring has nothing to paint, but it is listening.
    expect(document.activeElement).toBe(document.body);

    press('ArrowDown');
    press('ArrowDown');
    press('Enter');
    // Still nothing to activate: the presses are held, not thrown away.
    expect(onActivate).not.toHaveBeenCalled();

    // The season arrives: the ring takes its initial stop, replays ↓↓ and OK lands two stops down.
    rerender(<ColumnsHarness rows={[0, 0, 4]} initial={focus(2, 0)} onActivate={onActivate} />);

    expect(document.activeElement).toBe(cardAt(2, 2));
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledWith(focus(2, 2));
  });

  it('drops nothing when the screen is not enabled: the listener is not installed at all', () => {
    const onActivate = vi.fn();
    function Disabled(): ReactElement {
      useTvFocus({ rows: [3], enabled: false, onActivate });
      return <div />;
    }

    render(<Disabled />);
    press('Enter');
    expect(onActivate).not.toHaveBeenCalled();
  });
});

describe('moveOnStopMap — a grid row (T51 §3)', () => {
  /**
   * The shape `/tv/season` states: a header of two tabs, a wall of eleven posters that wraps into
   * two lines of six, and a pager below. The wall is a `grid` row because neither a line nor a
   * column can describe it.
   */
  const wall: TvStopMap = [
    { axis: 'horizontal', count: 2, down: 1 },
    { axis: 'grid', count: 11, up: 0, down: 2 },
    { axis: 'horizontal', count: 2, up: 1 },
  ];
  const columns = (): number => 6;

  it('walks a line and clamps at its end instead of wrapping onto the next one', () => {
    expect(moveOnStopMap(focus(1, 4), 'ArrowRight', wall, { columns })).toEqual(focus(1, 5));
    // The sixth poster is the end of the line: → does not become the first of the line below.
    expect(moveOnStopMap(focus(1, 5), 'ArrowRight', wall, { columns })).toBeNull();
    expect(moveOnStopMap(focus(1, 0), 'ArrowLeft', wall, { columns })).toBeNull();
  });

  it('changes line by the measured column count and clamps on a short last line', () => {
    expect(moveOnStopMap(focus(1, 0), 'ArrowDown', wall, { columns })).toEqual(focus(1, 6));
    expect(moveOnStopMap(focus(1, 7), 'ArrowUp', wall, { columns })).toEqual(focus(1, 1));
    /*
     * ↓ from the full first line: the last line holds five posters, so the sixth column has nothing
     * under it. The press is a no-op — sliding onto the last poster (`count - 1`) would be the
     * teleport the television measured, two columns to the left of the one the viewer pointed at.
     */
    expect(moveOnStopMap(focus(1, 5), 'ArrowDown', wall, { columns })).toBeNull();
    // A one-column wall (the phone) is a list: every ↓ is one poster down.
    expect(moveOnStopMap(focus(1, 2), 'ArrowDown', wall, { columns: 1 })).toEqual(focus(1, 3));
  });

  it('leaves the wall for its declared neighbours, keeping the column it was on', () => {
    expect(moveOnStopMap(focus(1, 0), 'ArrowUp', wall, { columns })).toEqual(focus(0, 0));
    // Fifth poster of the first line → the header, clamped to its last stop.
    expect(moveOnStopMap(focus(1, 4), 'ArrowUp', wall, { columns })).toEqual(focus(0, 1));
    // ↓ on the last line is the pager; its two stops clamp the column the poster was on.
    expect(moveOnStopMap(focus(1, 6), 'ArrowDown', wall, { columns })).toEqual(focus(2, 0));
    expect(moveOnStopMap(focus(1, 10), 'ArrowDown', wall, { columns })).toEqual(focus(2, 1));
    // The pager is the end of the page in both directions.
    expect(moveOnStopMap(focus(2, 0), 'ArrowDown', wall, { columns })).toBeNull();
    expect(moveOnStopMap(focus(0, 1), 'ArrowUp', wall, { columns })).toBeNull();
  });

  it('re-enters a wall whose page changed under the ring', () => {
    // The ring was on poster 12 of a page that is gone: the answer is the top-left, never a crash.
    expect(moveOnStopMap(focus(1, 12), 'ArrowRight', wall, { columns })).toEqual(focus(1, 0));
    // A wall that got *wider* (a smaller panel) still answers about the stop it really holds.
    expect(moveOnStopMap(focus(1, 9), 'ArrowRight', wall, { columns: 3 })).toEqual(focus(1, 10));
  });
});

describe('nearestInBand', () => {
  /** A poster-sized box from its top-left corner, in the coordinates the browser reports. */
  const box = (x: number, y: number): StopBox => ({ x, y, width: 269, height: 481 });

  /** One tab of the header row: `y` and the height are the row's, the width is each tab's. */
  const tab = (x: number, width: number): StopBox => ({ x, y: 38, width, height: 53 });

  /** One chip of the series screen's first line, same split between the row's `y` and the chip's. */
  const chip = (x: number, width: number): StopBox => ({ x, y: 651, width, height: 58 });

  /** The season's own column, the box the ring crosses *from*: same `x` and width, one per depth. */
  const banner = (y: number): StopBox => ({ x: 1076, y, width: 772, height: 125 });

  /**
   * The geometry `/tv/season` really paints at 1920: six posters of 269 px over three tabs of 190,
   * 216 and 235 px that start 690 px right of the wall's first column. The tabs are not aligned with
   * the posters, which is why the index never answered the question.
   */
  const tabs = (): BandCandidate[] => [
    { index: 0, box: tab(826, 190) },
    { index: 1, box: tab(1026, 216) },
    { index: 2, box: tab(1252, 235) },
  ];

  it('lands ↑ on the tab painted over the poster, not on the tab with the same number', () => {
    // Third poster (x 1016) is the fourth column: the tab over it is «Próxima temporada».
    expect(nearestInBand(box(1016, 115), tabs(), 'ArrowUp')).toBe(1);
    // Fifth and sixth poster are under «Temporadas passadas».
    expect(nearestInBand(box(1309, 115), tabs(), 'ArrowUp')).toBe(2);
    expect(nearestInBand(box(1603, 115), tabs(), 'ArrowUp')).toBe(2);
    // The first three columns have no tab over them but the first one.
    expect(nearestInBand(box(136, 115), tabs(), 'ArrowUp')).toBe(0);
    expect(nearestInBand(box(723, 115), tabs(), 'ArrowUp')).toBe(0);
  });

  it('enters a row that shares one band from the edge the ring crosses from', () => {
    // The chips of `/tv/series` are all on one line: the band cannot choose, the crossing edge can.
    const chips: BandCandidate[] = [
      { index: 0, box: chip(64, 173) },
      { index: 1, box: chip(249, 187) },
      { index: 2, box: chip(448, 138) },
    ];
    expect(nearestInBand(banner(-32), chips, 'ArrowLeft')).toBe(2);
    expect(nearestInBand(banner(1353), chips, 'ArrowLeft')).toBe(2);
  });

  it('answers nothing when the row has no box to read', () => {
    expect(nearestInBand(box(0, 0), [], 'ArrowDown')).toBeNull();
  });
});
