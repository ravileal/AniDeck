import { useCallback } from 'react';
import { focusTvSearchField } from '../focus/dom';
import type { TvStage } from '../tvStage';
import { enterIndex, inlineIndex, lineIndex, stopOf } from './stops';
import type { FlatStop } from './stops';
import type { TvHomeSection } from './types';

/**
 * ↑/↓ and ←/→ over the band and the two carousels sharing one ring.
 *
 * Two moves wear each key, in this order: first inside the section (a line of *this* row, measured
 * by its own column count), then — only at the edge — the neighbouring section. The band is the
 * third case: it holds one entry at a time, so ←/→ are its pager and the ring never leaves the
 * card. The bar sits above the page: ↑ on the very first row hands the ring back to it through
 * `handOver`, which is the shell's `stage.enterRail`. ← is never a hand-over any more — the bar has
 * no left column to return from.
 */
export interface ShelfMovesOptions {
  view: readonly TvHomeSection[];
  flat: readonly FlatStop[];
  focusedId: string | null;
  columnsForSection: (sectionIndex: number) => number;
  stage: TvStage;
  focusCard: (id: string) => void;
  activateAt: (section: number, index: number) => void;
  /** ↑ on the first row of a shell: the bar takes the ring and remembers the card. */
  handOver: (section: number, index: number) => void;
  /** ←/→ on the band: the pager walks its entries in place, wrapping. */
  cycleBand: (direction: -1 | 1) => void;
}

export interface ShelfMoves {
  vertical: (direction: -1 | 1) => void;
  horizontal: (direction: -1 | 1) => void;
  /** OK, resolved against the stop the ring names. */
  activate: () => void;
}

export function useShelfMoves(options: ShelfMovesOptions): ShelfMoves {
  const {
    view,
    flat,
    focusedId,
    columnsForSection,
    stage,
    focusCard,
    activateAt,
    handOver,
    cycleBand,
  } = options;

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
   * ↑/↓. At the top/bottom line the press belongs to the neighbouring section; ↑ on the very first
   * row is the bar above the page (only a screen mounted inside a shell has one), ↓ on the last is
   * the end of the page.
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

      if (direction < 0 && here.section === 0 && stage.hasRail) {
        /* S54 item 2: ↑ on the search wall is not a way to the menu — it gives the caret back
         * to the field (a no-op with the field closed), never a hand-over to the bar. */
        if (section.id === 'search') {
          if (focusTvSearchField()) stage.claimRing('field');
          return;
        }
        handOver(here.section, here.index);
        return;
      }

      crossInto(here, columns, direction);
    },
    [
      columnsForSection,
      crossInto,
      flat,
      focusCard,
      focusIn,
      focusedId,
      handOver,
      stage.hasRail,
      view,
    ],
  );

  /**
   * ←/→. Inside a row they walk the line and stay there; at either end the press clamps, because
   * the sections are stacked and the one below is not the neighbour of a line's last card. The band
   * has no line to walk: the two keys page its entries in place.
   */
  const horizontal = useCallback(
    (direction: -1 | 1): void => {
      if (focusedId === null) return;
      const here = stopOf(flat, focusedId);
      if (here === null) return;
      const section = view[here.section];
      if (section === undefined) return;
      if (section.kind === 'band') {
        cycleBand(direction);
        return;
      }

      const columns = columnsForSection(here.section);
      const inside = inlineIndex(section.cards.length, columns, here.index, direction);
      if (inside !== null) focusIn(here.section, inside);
    },
    [columnsForSection, cycleBand, focusIn, focusedId, flat, view],
  );

  const activate = useCallback((): void => {
    if (focusedId === null) return;
    const here = stopOf(flat, focusedId);
    if (here !== null) activateAt(here.section, here.index);
  }, [activateAt, flat, focusedId]);

  return { vertical, horizontal, activate };
}
