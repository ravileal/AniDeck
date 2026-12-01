/**
 * The horizontal scroll that keeps the focused card visible, and nothing more.
 *
 * The public entry point is `clampScroll` in `tv/useTvFocus`: its six positional arguments are the
 * tested contract, and the web profile caps parameters at five, so the shape the tests call stays in
 * that (already ratcheted) file and the arithmetic lives here, named.
 */

/** One landing: where the shelf is scrolled to, where the card starts, and how wide the track is. */
export interface ScrollLanding {
  /** The track's current `scrollLeft`. */
  current: number;
  /** The card's offset inside the track (`offsetLeft`). */
  itemStart: number;
  /** The card's own width. */
  itemSize: number;
  /** The track's visible width (`clientWidth`). */
  viewport: number;
  /** The hard ceiling, `scrollWidth - clientWidth`. */
  maxScroll: number;
  /** The track's own horizontal padding, in px. */
  inset?: number;
}

/**
 * `current`, `itemStart` and `viewport` are `scrollLeft`, the card's offset inside the track and the
 * track's visible width. A card already fully visible returns `current` unchanged — the shelf must
 * not drift while the ring walks cards that were already on screen. The two edges are landings on
 * purpose: a card just out of view is placed flush against the edge instead of centred, so the
 * neighbouring card that comes next is half visible and the ring reads as a direction, not a jump.
 * `maxScroll` is the hard ceiling (`scrollWidth - clientWidth`), so a short last card cannot push
 * the shelf past its end.
 *
 * `inset` is the track's own horizontal padding. It matters at both ends: `offsetLeft` already
 * includes the padding, so a plain landing on `itemStart` would scroll the shelf's 48px safe margin
 * away and leave the first card (and its 1.04 ring) touching the panel edge — measured at 390px
 * wide, the focused card came out 6px outside the viewport. Subtracting the inset keeps the margin
 * where the layout put it.
 *
 * The vertical list of the series screen is *not* this function's job (T40 §3): it centres the
 * focused episode through `focusScrollDelta`, in one pass, and a second clamp here fought it — it
 * landed flush on the edge and never moved a card that was already visible, which is exactly the
 * "only when it leaves the border" behaviour the spec removed.
 */
export function scrollToCard(landing: ScrollLanding): number {
  const { current, itemStart, itemSize, viewport, maxScroll } = landing;
  const inset = landing.inset ?? 0;
  const ceiling = Number.isFinite(maxScroll) ? Math.max(0, maxScroll) : 0;
  const padding = Number.isFinite(inset) ? Math.max(0, inset) : 0;
  let next = Number.isFinite(current) ? current : 0;

  if (Number.isFinite(itemSize) && Number.isFinite(viewport) && itemSize > 0 && viewport > 0) {
    const start = itemStart - padding;
    if (start < next) next = start;
    else if (itemStart + itemSize + padding > next + viewport) {
      next = itemStart + itemSize + padding - viewport;
    }
  }

  if (next < 0) next = 0;
  if (next > ceiling) next = ceiling;
  return next;
}

/**
 * The track's horizontal padding, in px. `getComputedStyle` is the only way to read what the
 * stylesheet decided (48px at 1080p, 24px below 900px), and jsdom answers `''` — hence the `|| 0`.
 */
export function horizontalPadding(element: Element): number {
  const value = Number.parseFloat(getComputedStyle(element).paddingLeft);
  return Number.isFinite(value) ? value : 0;
}
