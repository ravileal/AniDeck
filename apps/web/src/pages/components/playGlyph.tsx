import type { ReactElement } from 'react';

/**
 * The play control's glyph (T85).
 *
 * It is an SVG and not the `▶` character because the *preparing* face of the control has to carry
 * **no text node at all**: a text arrow would be a legend the layout could not drop, and the whole
 * point is that the turning border is the only message.
 *
 * It lives next to the play control, not in `icons.tsx`, for the same reason the control does: the
 * row's play face is the only consumer.
 */
export const PlayIcon = (): ReactElement => (
  <svg className="episode-play-glyph" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <path d="M9 7.5v9l7.5-4.5z" fill="currentColor" />
  </svg>
);
