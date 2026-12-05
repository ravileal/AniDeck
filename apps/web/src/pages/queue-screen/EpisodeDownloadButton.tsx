import type { CSSProperties, ReactElement } from 'react';
import { DownloadIcon } from '../components/icons';
import '../components/episodeActions.css';

/**
 * The row's download control, and the **only** carrier of a download's share.
 *
 * The share used to arrive twice: a `conic-gradient` frame around the *play* button and a
 * `Baixando 42%` badge in the status column. Two controls for one number, and words on a row whose
 * glyph already says what it is. The owner's rule is one carrier:
 *
 * - the **download button's own border** is the progress (the ring fills to the share);
 * - its legend is a single `42%` — no `Baixando`, no `faltam 12 min`, no second sentence.
 *
 * So while a proven transfer is in flight the control replaces its glyph with the number: the ring
 * around it is the arc, the number inside it is the share, and the accessible name still says what
 * the press opens (plus the share, for a screen reader that cannot see an arc).
 */

export interface EpisodeDownloadButtonProps {
  /** `S01E03` — the row's code, for the accessible name. */
  code: string;
  /** 0–100 of a proven transfer, or `null` when no client sample confirms one. */
  percent: number | null;
  /**
   * The client's own verdict is `moving` — bytes are arriving right now. The arc is painted from
   * `percent` alone; this flag only lets the ring's dot orbit, so a stalled transfer keeps the
   * same arc and stands still.
   */
  moving: boolean;
  /** Another row's write is in flight: the control waits with the rest of the row. */
  disabled: boolean;
  onOpen: () => void;
}

/** A share the paint can use: whole, inside 0–100, `null` when the number is not a number. */
const shareOf = (percent: number | null): number | null =>
  percent === null || !Number.isFinite(percent)
    ? null
    : Math.max(0, Math.min(100, Math.round(percent)));

export function EpisodeDownloadButton({
  code,
  percent,
  moving,
  disabled,
  onOpen,
}: EpisodeDownloadButtonProps): ReactElement {
  const share = shareOf(percent);
  const label =
    share === null
      ? `Opções de download de ${code}`
      : `Opções de download de ${code}, ${String(share)}% baixado`;

  return (
    <button
      type="button"
      className="episode-download"
      /*
       * `data-download-progress` is the arc's switch and its value for tests and assistive tools;
       * `--episode-progress` is the only number React knows — the paint stays CSS's business.
       */
      data-download-progress={share === null ? undefined : String(share)}
      /* The orbit's switch, from the client's own verdict: absent while the transfer stands still. */
      data-moving={share !== null && moving ? 'true' : undefined}
      style={
        share === null
          ? undefined
          : ({ ['--episode-progress' as string]: String(share) } as CSSProperties)
      }
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      {share === null ? <DownloadIcon /> : <span className="episode-download-pct">{share}%</span>}
    </button>
  );
}
