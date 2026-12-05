import type { ReactElement } from 'react';
import type { StillButtonOptions } from './types';

/**
 * The failure's corner on the still (T85): the `i` that opens the dialog with the api's reason.
 *
 * It sits where the play control never is — a failed row has nothing to open — and it lives in its
 * own module because the corner, its glyph and its sentence are one thing: `buttons.tsx` only
 * dispatches to it.
 */

/** The `i` a failed row wears where the player used to be. */
export const InfoGlyph = (): ReactElement => (
  <svg className="tv-series-info-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" strokeWidth="1.9" />
    <path
      d="M12 11v5.4M12 7.6v.6"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
  </svg>
);

export function InfoCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  const label = `Por que ${display.code} falhou`;
  return (
    <button
      type="button"
      className="tv-series-info-button"
      data-info-id={display.key}
      data-info-focused={focus.subfocus === 'info' ? 'true' : 'false'}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers.info?.();
      }}
      aria-label={label}
      title={label}
    >
      <InfoGlyph />
    </button>
  );
}
