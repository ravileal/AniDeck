/**
 * The three facts about a TV remote that are not a matter of taste.
 *
 * They live in one file because they are read from both halves of the engine — the React shell and
 * the pure walks — and because a number with a reason is worth more than a number inline: the back
 * key has no `key`, only a `keyCode`; a line always holds at least one card, even in jsdom; and a
 * shelf that is scrolled is marked so a card can find its own scroller without a prop chain.
 */

/** webOS' back key. It arrives as a raw keyCode and no `key`, so it has to be matched by number. */
export const TV_BACK_KEY_CODE = 461;

/** Columns the ring assumes when the layout cannot be measured (jsdom, a card not painted yet). */
export const FALLBACK_COLUMNS = 1;

/** Marker the shelf track carries, so a card can find its own scroller without a prop chain. */
export const TV_SHELF_SELECTOR = '[data-tv-shelf]';
