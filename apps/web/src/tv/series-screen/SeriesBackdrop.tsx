import type { ReactElement } from 'react';

/**
 * The art and the way out (T37 F5, T40 §1, S2 pedido 2).
 *
 * The banner is a control, not decoration: a click focuses and activates the still it belongs to,
 * which is why it takes a handler. The round arrow is the screen's only written instruction left —
 * a remote user reads it as "back", and it is a stop of the ring like any other, so it receives the
 * ring's own ref and `data-focused`.
 */
export interface SeriesBackdropProps {
  /** The banner AniList gave, else the cover; `null` while the season is unread. */
  backdrop: string | null;
  /** The round arrow is the ring's stop right now. */
  backFocused: boolean;
  /** `ring.registerCard(BACK_ROW, 0)`: the element the ring focuses and measures. */
  backRef: (element: HTMLElement | null) => void;
  /** The arrow, and the shelf's route. */
  onBack: () => void;
  /** A click on the art: focus and activate the still it belongs to. */
  onActivate: () => void;
}

export function SeriesBackdrop({
  backdrop,
  backFocused,
  backRef,
  onBack,
  onActivate,
}: SeriesBackdropProps): ReactElement {
  return (
    <>
      {/* The art is a control (T40 §1), not decoration: a click focuses and activates the still it
          belongs to. `aria-hidden` stays because the ring is the accessible control. */}
      <div className="tv-series-backdrop" aria-hidden="true" data-tv-banner onClick={onActivate}>
        {backdrop === null ? null : (
          <img className="tv-series-backdrop-image" src={backdrop} alt="" data-tv-backdrop />
        )}
        <div className="tv-series-scrim" />
      </div>

      {/* The screen's only written instruction is gone (S2, pedido 2): a round arrow in the top-left
          corner is what a remote user reads as "back", and it is a stop of the ring like any other. */}
      <button
        type="button"
        className="tv-series-back"
        data-tv-card
        data-tv-back
        data-card-id="back"
        data-focused={backFocused ? 'true' : 'false'}
        tabIndex={-1}
        ref={backRef}
        onClick={onBack}
        aria-label="Ir para a biblioteca"
      >
        <svg className="tv-series-back-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M14.5 4.5 7 12l7.5 7.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </>
  );
}
