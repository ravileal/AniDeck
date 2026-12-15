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
 * The two selectors of the navigation, old and new: the side rail and the top bar.
 *
 * The bar replaced the rail (run anime-tracker-ui-v3) but kept the same contract — its items are
 * real buttons with their own listener, and a press made while the focus sits in it belongs to the
 * navigation, never to the wall behind it. Matching both is what keeps a screen's capture-phase
 * grammar (`seasonKeys`) from swallowing `←`/`→`/`↑` while the viewer walks the bar.
 */
const NAVIGATION = '[data-tv-rail], [data-tv-topnav]';

/**
 * `true` while the browser's focus sits in the TV navigation (T66 §1, run anime-tracker-ui-v3).
 *
 * A `←` on the leftmost column of a grid hands the ring to the rail; the hold in `useFocusPaint`
 * re-asserts the card for up to two seconds after a move, and without this guard it pulled the focus
 * straight back out of the sidebar — the rail painted `data-expanded="true"` for one frame and the
 * card was selected again, which is the same dead end the viewer reported, one frame later.
 */
export function isInRail(target: unknown): boolean {
  if (target === null || typeof target !== 'object') return false;
  const element = target as { closest?: unknown };
  if (typeof element.closest !== 'function') return false;
  return (element.closest as (selector: string) => Element | null)(NAVIGATION) !== null;
}

/**
 * The TV search field, when a bar paints one (run anime-tracker-ui-v4).
 *
 * Escape on the wall under a standing query is "limpar tudo": the term goes and the **caret comes
 * back to the field**, because that is where the viewer was typing and the wall's ring must not
 * steal it on the way back. The shelf and the bar are different subtrees (the field lives in the
 * top bar), so the intent travels as a DOM focus on the one element the bar marks for it.
 */
export function focusTvSearchField(): boolean {
  const field = document.querySelector<HTMLInputElement>('[data-tv-rail-search] input');
  if (field === null) return false;
  field.focus({ preventScroll: true });
  return true;
}
