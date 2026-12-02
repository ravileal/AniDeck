import type { CSSProperties } from 'react';

/**
 * The chip that carries a control over the artwork (T-H4).
 *
 * The kit's `glass` variant backs a button with `--ui-bg` at 62% over whatever sits behind it. On
 * the bench's white cover that blends to about `#686d76`, and the idle bookmark — drawn in
 * `--ui-text-3` — lands near 1.6:1: the control is there, but the eye cannot find it. The chip
 * instead paints the card's own surface (`--surface`) and edges it with `--ui-border`, so the same
 * glyph keeps its contrast over a white, a black or a busy cover. Nothing here is a literal colour:
 * the chip and its edge are tokens, and the caller only picks the token the glyph wears.
 */
export function coverChipStyle(
  color: 'var(--ui-accent)' | 'var(--muted)' | 'var(--ui-text)',
): CSSProperties {
  return {
    background: 'var(--surface)',
    border: '1px solid var(--ui-border)',
    boxShadow: 'var(--ui-shadow)',
    // The backing is opaque now; a blur pass behind it would only cost compositing.
    backdropFilter: 'none',
    WebkitBackdropFilter: 'none',
    color,
  };
}
