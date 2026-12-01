/**
 * The two questions the engine asks about whatever currently holds the browser's focus.
 *
 * Both are narrow on purpose: jsdom hands over partial elements, and a screen's own input, or the
 * TV rail, must be able to keep the focus the viewer put there.
 */

/** A pressed key that belongs to a text field is the field's, not the ring's. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return element.isContentEditable === true;
}

/**
 * `true` while the browser's focus sits in the TV rail (T66 §1).
 *
 * A `←` on the leftmost column of a grid hands the ring to the rail; the hold in `useFocusPaint`
 * re-asserts the card for up to two seconds after a move, and without this guard it pulled the focus
 * straight back out of the sidebar — the rail painted `data-expanded="true"` for one frame and the
 * card was selected again, which is the same dead end the viewer reported, one frame later.
 */
export function isInRail(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false;
  const element = target as { closest?: unknown };
  if (typeof element.closest !== 'function') return false;
  return (element.closest as (selector: string) => Element | null)('[data-tv-rail]') !== null;
}
