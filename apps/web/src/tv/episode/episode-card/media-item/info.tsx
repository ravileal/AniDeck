import type { CSSProperties, ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import { PREPARING_PLAYER_COPY } from '../service/copy';
import { flag } from './ActionButton';
import { PlayGlyph, SoonGlyph, WatchedGlyph } from './glyphs';

/**
 * The small paint pieces the failure and the orb share: the `i` glyph of the failure corner
 * (painted by `double-button/DoubleButton.tsx` from the facade's spec), the retry glyph and the
 * circle that turns the row's state into one shape. The corner dispatch and the ring derivations
 * that used to live here now come from the action service's slot spec.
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

/** The circular arrow the failed row's retry wears (T87). */
export const RetryGlyph = (): ReactElement => (
  <svg className="tv-series-retry-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** The face inside the ring: one shape per answer, in the orb's own vocabulary. */
function OrbFace({ display, retry }: { display: EpisodeDisplay; retry: boolean }): ReactElement {
  if (retry) return <RetryGlyph />;
  const { orb } = display;
  if (orb.variant === 'watched') return <WatchedGlyph />;
  if (orb.variant === 'soon') return <SoonGlyph />;
  if (orb.minutes === null) return <PlayGlyph />;
  return (
    <>
      <span className="tv-series-orb-minutes">{orb.partial ? '<1' : orb.minutes}</span>
      <span className="tv-series-orb-unit">m</span>
    </>
  );
}

/** What the circle is wearing: the failure's retry arrow, the download share, or its own verdict. */
export function orbKind({
  display,
  retry,
  downloading,
}: {
  display: EpisodeDisplay;
  retry: boolean;
  downloading: boolean;
}): string {
  if (retry) return 'retry';
  if (downloading) return 'download';
  return display.orb.variant;
}

/** The whole sentence the circle speaks: the retry, the wait, or the row's own label. */
export function orbLabel({
  display,
  retry,
  playBusy,
  downloading,
}: {
  display: EpisodeDisplay;
  retry: boolean;
  playBusy: boolean;
  downloading: boolean;
}): string {
  if (retry) return `Tentar de novo ${display.code}`;
  if (playBusy) return PREPARING_PLAYER_COPY;
  if (downloading) return `Assistir enquanto baixa · ${display.ringPercent}%`;
  return display.orb.label;
}

export interface OrbSurfaceProps {
  display: EpisodeDisplay;
  retry: boolean;
  playBusy: boolean;
  downloading: boolean;
  percent: number;
  label: string;
  kind: string;
}

export function OrbSurface({
  display,
  retry,
  playBusy,
  downloading,
  percent,
  label,
  kind,
}: OrbSurfaceProps): ReactElement {
  return (
    <span
      className="tv-series-orb"
      data-tv-orb={kind}
      data-play-busy={flag(playBusy)}
      data-ring-percent={String(percent)}
      data-partial={display.orb.partial ? 'true' : 'false'}
      style={{ ['--tv-ring']: String(percent) } as CSSProperties}
      title={label}
      aria-label={downloading || playBusy ? label : undefined}
      aria-busy={flag(playBusy)}
      aria-hidden={downloading || playBusy || retry ? undefined : 'true'}
    >
      <span className="tv-series-orb-ring" />
      {playBusy ? <span className="tv-series-orb-busy" aria-hidden="true" /> : null}
      <span className="tv-series-orb-face">
        <OrbFace display={display} retry={retry} />
      </span>
    </span>
  );
}
