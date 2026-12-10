import { describe, expect, it } from 'vitest';
import {
  defaultStopOf,
  enterIndex,
  flatStops,
  inlineIndex,
  lineIndex,
  sectionsKeyOf,
  stopOf,
} from './stops';
import type { TvHomeCard, TvHomeSection } from './types';

/**
 * The ring's arithmetic, on its own. The page's suite walks it with real key presses; this states
 * the same rules as numbers, so a crossing that clamps or a line that refuses to wrap fails here
 * with the index it landed on instead of a card id in the DOM.
 */

const card = (id: string): TvHomeCard => ({
  id,
  memoryId: id.split(':').slice(1).join(':'),
  kind: 'series',
  title: id,
  episode: null,
  meta: '',
  badge: null,
  progress: null,
  cover: null,
  wide: null,
  still: null,
  href: null,
  anilistId: null,
  seriesId: null,
});

/** Two shelves: three cards, then one. */
const shelf = (id: 'recent' | 'continue' | 'library', ids: string[]): TvHomeSection => ({
  id,
  title: id,
  cards: ids.map(card),
});

const view = (): TvHomeSection[] => [
  shelf('recent', ['recent:series:1', 'recent:series:2', 'recent:series:3']),
  shelf('continue', ['continue:series:4']),
];

describe('flatStops / sectionsKeyOf', () => {
  it("flattens the shelves in reading order, keeping each card's section and index", () => {
    const flat = flatStops(view());

    expect(flat.map((stop) => stop.id)).toEqual([
      'recent:series:1',
      'recent:series:2',
      'recent:series:3',
      'continue:series:4',
    ]);
    expect(flat[2]).toMatchObject({ section: 0, index: 2 });
    expect(flat[3]).toMatchObject({ section: 1, index: 0 });
    expect(flat[3]?.memoryId).toBe('series:4');
  });

  it('keys the paint by section and card, so a grown section changes the key', () => {
    expect(sectionsKeyOf(view())).toBe(
      'recent:recent:series:1|recent:series:2|recent:series:3;continue:continue:series:4',
    );
    expect(sectionsKeyOf([])).toBe('');
  });

  it('finds a stop by id and answers null for a card that stopped existing', () => {
    const flat = flatStops(view());
    expect(stopOf(flat, 'continue:series:4')?.section).toBe(1);
    expect(stopOf(flat, 'library:series:9')).toBeNull();
  });
});

describe('defaultStopOf', () => {
  const flat = flatStops(view());

  it('opens on the first card when nothing was remembered', () => {
    expect(defaultStopOf(flat, null)).toBe('recent:series:1');
    expect(defaultStopOf([], 'recent:series:1')).toBeNull();
  });

  it('prefers the exact card, then the same series anywhere, then the top of the page', () => {
    expect(defaultStopOf(flat, 'recent:series:3')).toBe('recent:series:3');
    // The recent stop vanished (the episode was finished); the series' library card is the landing.
    expect(defaultStopOf(flat, 'series:4')).toBe('continue:series:4');
    expect(defaultStopOf(flat, 'series:99')).toBe('recent:series:1');
  });
});

describe('lineIndex', () => {
  it('keeps the column when the line changes', () => {
    // Three tracks, eight cards: 3 + 3 + 2.
    expect(lineIndex(8, 3, 1, 1)).toBe(4);
    expect(lineIndex(8, 3, 1, -1)).toBeNull();
    expect(lineIndex(8, 3, 7, 1)).toBeNull();
  });

  it('keeps the card it is on when the line below has no card under it', () => {
    expect(lineIndex(8, 3, 2, 1)).toBe(5);
    // Three tracks, eight cards: the last line holds two, so the third column has nothing under
    // it. The press keeps the card — clamping onto `count - 1` slid the ring one column left.
    expect(lineIndex(8, 3, 5, 1)).toBe(5);
  });

  it('answers nothing when there is nothing to walk', () => {
    expect(lineIndex(0, 3, 0, 1)).toBeNull();
  });
});

describe('inlineIndex', () => {
  it('walks a line and stops at its edges', () => {
    expect(inlineIndex(8, 3, 0, 1)).toBe(1);
    expect(inlineIndex(8, 3, 2, 1)).toBeNull();
    expect(inlineIndex(8, 3, 3, -1)).toBeNull();
    expect(inlineIndex(8, 3, 4, -1)).toBe(3);
  });

  it('has no line to walk in a single-column shelf', () => {
    expect(inlineIndex(3, 1, 0, 1)).toBeNull();
  });
});

describe('enterIndex', () => {
  it('enters a grid on the first line going down, keeping the column', () => {
    expect(enterIndex({ count: 7, columns: 3, fromIndex: 1, fromColumns: 3, direction: 1 })).toBe(
      1,
    );
  });

  it('enters a grid on the last line going up, keeping the column', () => {
    expect(enterIndex({ count: 7, columns: 3, fromIndex: 1, fromColumns: 3, direction: -1 })).toBe(
      6,
    );
  });

  it('never lands past the end of a shorter section', () => {
    expect(enterIndex({ count: 2, columns: 3, fromIndex: 2, fromColumns: 3, direction: 1 })).toBe(
      1,
    );
    expect(enterIndex({ count: 0, columns: 3, fromIndex: 5, fromColumns: 3, direction: 1 })).toBe(
      0,
    );
  });

  it('treats a one-column neighbour as the position, clamped — not as its last card', () => {
    expect(enterIndex({ count: 5, columns: 1, fromIndex: 2, fromColumns: 3, direction: -1 })).toBe(
      2,
    );
    expect(enterIndex({ count: 2, columns: 1, fromIndex: 4, fromColumns: 3, direction: 1 })).toBe(
      1,
    );
  });
});
