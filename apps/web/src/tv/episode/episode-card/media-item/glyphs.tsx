import type { ReactElement } from 'react';

/**
 * The media-item skin's glyphs — the shapes the TV already ships (T40 §5, T44, T70).
 *
 * They are icons, not decisions: which verb carries which glyph was answered by `actionsFor` and by
 * the corner table in `buttons.tsx`.
 */

export const DownloadGlyph = (): ReactElement => (
  <svg className="tv-series-download-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M12 4.5v9.5m0 0 3.6-3.6M12 14l-3.6-3.6M5.5 18.5h13"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const DeleteGlyph = (): ReactElement => (
  <svg className="tv-series-delete-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M4.5 7h15M9.5 7V4.8h5V7M7 7l.9 12.2h8.2L17 7M10.2 10.5v5.2M13.8 10.5v5.2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const ConfirmGlyph = (): ReactElement => (
  <svg className="tv-series-delete-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M5 12.5 10 17.5 19 7"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const StopGlyph = (): ReactElement => (
  <svg className="tv-series-cancel-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" strokeWidth="1.9" />
    <path
      d="M8.6 15.4 15.4 8.6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
    />
  </svg>
);

/** The check the watched circle wears. */
export const WatchedGlyph = (): ReactElement => (
  <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M5 12.5 10 17.5 19 7"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** The stopwatch a not-yet-aired circle wears. */
export const SoonGlyph = (): ReactElement => (
  <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="13" r="7.4" fill="none" stroke="currentColor" strokeWidth="2.2" />
    <path
      d="M10 2.6h4M12 9.6v3.8l2.4 1.7"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
  </svg>
);

/** The play triangle a circle with nothing to say about minutes wears. */
export const PlayGlyph = (): ReactElement => (
  <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M9 6.5 18 12 9 17.5Z" fill="currentColor" />
  </svg>
);

/** The future episode's "add to monitoring": an eye with a plus, not the download arrow. */
export const MonitorOnGlyph = (): ReactElement => (
  <svg className="tv-series-monitor-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M2.6 12s3.4-6 9.4-6 9.4 6 9.4 6-3.4 6-9.4 6-9.4-6-9.4-6Z"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
    <circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <path
      d="M19.2 16.4v5M16.7 18.9h5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
  </svg>
);

/** The future episode's "stop monitoring": the same eye, struck through, with no plus. */
export const MonitorOffGlyph = (): ReactElement => (
  <svg className="tv-series-monitor-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M2.6 12s3.4-6 9.4-6 9.4 6 9.4 6-3.4 6-9.4 6-9.4-6-9.4-6Z"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
    <circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <path
      d="M4.4 19.6 19.6 4.4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
    />
  </svg>
);
