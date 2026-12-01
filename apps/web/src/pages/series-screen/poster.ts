import type { CSSProperties } from 'react';

/**
 * The 2:3 poster box of a detail header (T26.3).
 *
 * The hero card draws the series art at a fixed box so the title column starts at the same place on
 * every screen, whether the api has a cover or not; a series without art gets the same box with the
 * title's initials centred in it, which is why the fallback is built from the box instead of
 * restating its size. Typed as `CSSProperties` so a typo in a property name is a compile error
 * rather than a style the browser silently drops.
 */
export const POSTER_BOX: CSSProperties = {
  width: 96,
  height: 136,
  borderRadius: 8,
  objectFit: 'cover',
  flexShrink: 0,
  background: 'var(--ui-surface-2)',
};

/** The cover's fallback: the same box, with two letters centred where the art would be. */
export const posterFallback = (): CSSProperties => ({
  ...POSTER_BOX,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 24,
  fontWeight: 700,
});
