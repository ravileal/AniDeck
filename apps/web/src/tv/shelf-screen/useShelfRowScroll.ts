import { useEffect } from 'react';
import type { MutableRefObject } from 'react';
import { isTypingTarget } from './keys';
import { rowScrollPlan } from './rowScroll';
import { slideRow } from './slide';

/**
 * The carousel's horizontal pass: keep the focused card whole between the row's own margins.
 *
 * Same measure-then-move shape as the page's vertical pass (`useShelfCards`), on the other axis. The
 * window is the row's painted box minus the safe margin it paints as padding, so the number that
 * governs «is the card cut?» is the stylesheet's 64px and not a copy of it in TypeScript. Nothing is
 * animated when the card is already whole, and a viewer who asked for reduced motion gets it
 * placed, never slid (`rowScrollPlan`).
 */

/** `12px` → 12, and a missing value → 0. */
const px = (value: string): number => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** The viewer's own preference, read at the moment of the press (a TV can change it live). */
const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface ShelfRowScrollOptions {
  focusedId: string | null;
  /** The card registry's map: the focused card finds its own row through the DOM, no prop chain. */
  cardElements: MutableRefObject<Map<string, HTMLElement>>;
}

export function useShelfRowScroll(options: ShelfRowScrollOptions): void {
  const { focusedId, cardElements } = options;

  useEffect(() => {
    if (focusedId === null) return;
    // A field owns the focus while it has it — the bar's search must not be stolen mid-word.
    if (isTypingTarget(document.activeElement)) return;

    const card = cardElements.current.get(focusedId);
    if (card === undefined) return;
    const row = card.closest<HTMLElement>('[data-tv-grid]');
    if (row === null) return;
    // A wall is not a carousel: it has no sideways scroll to place a card into (`ShelfRowFrame`
    // says which layout it painted), and moving `scrollLeft` on it would be a no-op at best.
    if (row.getAttribute('data-tv-layout') === 'grid') return;

    const rect = card.getBoundingClientRect();
    // No layout at all (jsdom, or a section painted a frame ago): nothing to measure, nothing to do.
    if (!(rect.width > 0)) return;

    const box = row.getBoundingClientRect();
    const style = getComputedStyle(row);
    const plan = rowScrollPlan(
      { left: rect.left, right: rect.right },
      { left: box.left + px(style.paddingLeft), right: box.right - px(style.paddingRight) },
      prefersReducedMotion(),
    );
    if (plan === null) return;
    if (plan.behavior === 'auto') row.scrollLeft += plan.delta;
    else slideRow(row, plan.delta);
  }, [focusedId, cardElements]);
}
