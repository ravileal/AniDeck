import { useCallback } from 'react';
import type { TvStage } from '../tvStage';
import { columnOf, lineOf } from '../useTvFocus';
import { enterIndex, inlineIndex, lineIndex, stopOf } from './stops';
import type { FlatStop } from './stops';
import type { TvHomeSection } from './types';

/**
 * ↑/↓ and ←/→ over three grids sharing one ring (T66 §1).
 *
 * Two moves wear each key, in this order: first inside the section (a line of *this* grid, measured
 * by its own column count), then — only at the edge — the neighbouring section. The arithmetic is
 * `stops.ts`; this hook is the wiring: which section the viewer stands in, and which card the move
 * lands on. Leaving for the rail is not a move at all, so it goes back out through `handOver`.
 */
export interface ShelfMovesOptions {
  view: readonly TvHomeSection[];
  flat: readonly FlatStop[];
  focusedId: string | null;
  columnsForSection: (sectionIndex: number) => number;
  stage: TvStage;
  focusCard: (id: string) => void;
  activateAt: (section: number, index: number) => void;
  /** ← on the leftmost column of a shell: the rail takes the ring and remembers the line. */
  handOver: (section: number, line: number) => void;
}

export interface ShelfMoves {
  vertical: (direction: -1 | 1) => void;
  horizontal: (direction: -1 | 1) => void;
  /** OK, resolved against the stop the ring names. */
  activate: () => void;
}

export function useShelfMoves(options: ShelfMovesOptions): ShelfMoves {
  const { view, flat, focusedId, columnsForSection, stage, focusCard, activateAt, handOver } =
    options;

  const focusIn = useCallback(
    (section: number, index: number): void => {
      const card = view[section]?.cards[index];
      if (card !== undefined) focusCard(card.id);
    },
    [focusCard, view],
  );

  /**
   * The crossing into the neighbouring section, or nothing when there is no section that way. The
   * landing index keeps the column (clamped by `enterIndex`), which is what makes the whole page
   * reachable with two keys.
   */
  const crossInto = useCallback(
    (here: FlatStop, columns: number, direction: -1 | 1): void => {
      const target = here.section + direction;
      const section = view[target];
      if (section === undefined) return;
      focusIn(
        target,
        enterIndex({
          count: section.cards.length,
          columns: columnsForSection(target),
          fromIndex: here.index,
          fromColumns: columns,
          direction,
        }),
      );
    },
    [columnsForSection, focusIn, view],
  );

  /**
   * ↑/↓. At the top/bottom line the press belongs to the neighbouring section: ↑ on the very first
   * line of the page is the top of the page and does nothing, ↓ on the last one is the end of it.
   */
  const vertical = useCallback(
    (direction: -1 | 1): void => {
      if (flat.length === 0) return;
      const here = focusedId === null ? null : stopOf(flat, focusedId);
      if (here === null) {
        // ↓ on a page with no ring: the first card of the page.
        const first = flat[0];
        if (direction > 0 && first !== undefined) focusCard(first.id);
        return;
      }

      const section = view[here.section];
      if (section === undefined) return;
      const columns = columnsForSection(here.section);
      const inside = lineIndex(section.cards.length, columns, here.index, direction);
      if (inside !== null) {
        focusIn(here.section, inside);
        return;
      }

      crossInto(here, columns, direction);
    },
    [columnsForSection, crossInto, flat, focusCard, focusIn, focusedId, view],
  );

  /**
   * ←/→. Inside a grid they walk the line and stay there. At either end of a line the press clamps:
   * the sections are stacked, so the one below is not the neighbour of a line's last card — `→` on
   * the only card of «Lançando recentemente» used to drop the ring into the library, two rows down.
   * The one exception is the left edge, and it is T66 §1: a `←` on the leftmost column belongs to
   * the rail that sits there, and only a screen mounted inside a shell has a rail to hand it to.
   * The sections themselves are reached with ↑/↓, which is where they really are.
   */
  const horizontal = useCallback(
    (direction: -1 | 1): void => {
      if (focusedId === null) return;
      const here = stopOf(flat, focusedId);
      if (here === null) return;
      const section = view[here.section];
      if (section === undefined) return;

      const columns = columnsForSection(here.section);
      if (direction < 0 && columnOf(here.index, columns) === 0 && stage.hasRail) {
        handOver(here.section, lineOf(here.index, columns));
        return;
      }

      const inside = inlineIndex(section.cards.length, columns, here.index, direction);
      if (inside !== null) focusIn(here.section, inside);
    },
    [columnsForSection, focusIn, focusedId, handOver, stage.hasRail, view],
  );

  const activate = useCallback((): void => {
    if (focusedId === null) return;
    const here = stopOf(flat, focusedId);
    if (here !== null) activateAt(here.section, here.index);
  }, [activateAt, flat, focusedId]);

  return { vertical, horizontal, activate };
}
