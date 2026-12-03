import { scrollToCard } from './scroll';
import type { ScrollLanding } from './scroll';

/**
 * The landing rule the screens call, under the barrel's name.
 *
 * `current`, `itemStart` and `viewport` are `scrollLeft`, the card's offset inside the track and the
 * track's visible width. `inset` is the track's own horizontal padding: `offsetLeft` already includes
 * it, so a plain landing on `itemStart` would scroll the shelf's 48px safe margin away and leave the
 * first card (and its 1.04 ring) touching the panel edge — hence the name in the object instead of a
 * trailing positional default a caller can silently drop.
 *
 * The arithmetic itself is `scrollToCard` in `scroll`; this module is the name the engine exports,
 * kept beside it so a screen never has to know which of the two files the rule is written in.
 */
export function clampScroll(landing: ScrollLanding): number {
  return scrollToCard(landing);
}
