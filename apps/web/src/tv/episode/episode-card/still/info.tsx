import type { CSSProperties, ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import { PlayGlyph, SoonGlyph, WatchedGlyph } from './glyphs';
import type { StillButtonOptions } from './types';

/**
 * The failure's corner (T85) — the `i` that opens the dialog with the api's reason — and, since T87,
 * the small paint pieces the failure and the waits share: the retry glyph, the rings, and the circle
 * that turns the row's state into one shape. `buttons.tsx` and `orb.tsx` only dispatch to these.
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

/** A boolean as the data attribute the sheet and the specs read (`undefined` when false). */
export const flag = (value: boolean): 'true' | undefined => (value ? 'true' : undefined);

/** Transfer kinds with no usable sample: the client's queue or an unproven row is a wait, not a bar. */
const NO_SAMPLE = new Set(['queued', 'not_started', 'undetermined', 'absent']);

export interface CancelRingView {
  indeterminate: boolean;
  progress: number | null;
}

/** The cancel corner's ring, as one value: indeterminate while waiting, otherwise the known share. */
export function cancelRingOf({
  state,
  busy,
  confirming = false,
}: {
  state: StillButtonOptions['state'];
  busy: boolean;
  confirming?: boolean;
}): CancelRingView {
  // Confirmation is a question, not a loading state: no spinner.
  if (busy) return { indeterminate: true, progress: null };
  if (state.kind === 'preparing') {
    return confirming
      ? { indeterminate: false, progress: null }
      : { indeterminate: true, progress: null };
  }
  if (state.kind !== 'downloading') return { indeterminate: false, progress: null };
  if (NO_SAMPLE.has(state.transfer.kind)) {
    return confirming
      ? { indeterminate: false, progress: null }
      : { indeterminate: true, progress: null };
  }
  return { indeterminate: false, progress: state.percent };
}

export function progressAttr(progress: number | null): string | undefined {
  return progress === null ? undefined : String(progress);
}

export function progressStyle(progress: number | null): CSSProperties | undefined {
  return progress === null
    ? undefined
    : ({ ['--download-progress']: String(progress) } as CSSProperties);
}

/** One ring element per cancel state: spinning while indeterminate, a full arc when it knows. */
export function CancelRing({ ring }: { ring: CancelRingView }): ReactElement | null {
  if (ring.indeterminate) return <span className="tv-series-cancel-ring" aria-hidden="true" />;
  if (ring.progress === null) return null;
  return <span className="tv-series-cancel-progress" aria-hidden="true" />;
}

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
  if (playBusy) return 'Preparando o player…';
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
