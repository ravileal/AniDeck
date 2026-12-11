import type { ReactElement } from 'react';
import './tvLoading.css';

/**
 * The one loading block of the TV mode (operator's correction 10, run anime-tracker-ui-v5).
 *
 * Every screen used to say its wait in its own loose line — «Carregando…» in different classes,
 * different sizes, different places — and a slow read read as a broken screen. The correction asks
 * for something *visible* and *consistent*: the splash's own language, the AniDeck mark with the
 * brand ring turning around it, announced once as a status.
 *
 * The block is decoration plus one announcement: it owns no control, so the ring never lands while
 * the screen behind it has nothing to walk yet.
 */

/** The mark of the lockup, the same asset the splash paints (the TV assets are left untouched). */
export const TV_LOADING_MARK = '/brand/anideck-mark.webp';

export interface TvLoadingProps {
  /** What the screen is waiting for; the visible line and the status announcement. */
  label?: string;
  /**
   * The inline variant: the lazy season list's foot, where a full block would be a second screen.
   * Same mark, same ring, same announcement — a smaller object.
   */
  compact?: boolean;
}

export function TvLoading({
  label = 'Carregando…',
  compact = false,
}: TvLoadingProps): ReactElement {
  return (
    <div
      className={compact ? 'tv-loading tv-loading-compact' : 'tv-loading'}
      role="status"
      aria-live="polite"
      data-tv-loading
    >
      <span className="tv-loading-mark" aria-hidden="true">
        <img className="tv-loading-mark-img" src={TV_LOADING_MARK} alt="" />
        <span className="tv-loading-ring" />
      </span>
      <span className="tv-loading-label">{label}</span>
    </div>
  );
}
