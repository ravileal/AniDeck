import type { CSSProperties, ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import { PlayGlyph, SoonGlyph, WatchedGlyph } from './glyphs';

/**
 * The circle on a still (S2, pedido 5) — what replaced `assistido`, `faltam 12 min` and
 * `não iniciado` on the screen.
 *
 * Four faces and one ring: a check (watched, ring full), the minutes watched (in progress, ring at
 * the watched share), the total minutes (never started, ring empty) and a stopwatch (not aired yet,
 * ring empty). Everything a viewer needs in a word goes to `title` and to the still's `aria-label`;
 * what stays in the room is a shape that can be read from the sofa.
 *
 * While the episode is downloading the circle keeps the play glyph and its ring becomes the
 * **download share** (`ringPercent`, pushed by the queue stream): the still still opens the player —
 * watching while it downloads is the point — and the number is spoken, never printed as a second
 * line on the row.
 *
 * The fill is a CSS custom property (`--tv-ring`) and the stylesheet turns it into a
 * `conic-gradient`, so the number is the only thing React knows and the arc is the paint's business.
 */

/** The face inside the ring: one shape per answer, in the orb's own vocabulary. */
function OrbFace({ display }: { display: EpisodeDisplay }): ReactElement {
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

export function EpisodeOrbView({ display }: { display: EpisodeDisplay }): ReactElement {
  const { orb } = display;
  const downloading = display.downloadingOrb;
  const percent = display.ringPercent;
  const label = downloading ? `Assistir enquanto baixa · ${percent}%` : orb.label;
  return (
    <span
      className="tv-series-orb"
      data-tv-orb={downloading ? 'download' : orb.variant}
      data-ring-percent={String(percent)}
      data-partial={orb.partial ? 'true' : 'false'}
      style={{ ['--tv-ring']: String(percent) } as CSSProperties}
      title={label}
      aria-label={downloading ? label : undefined}
      aria-hidden={downloading ? undefined : 'true'}
    >
      <span className="tv-series-orb-ring" />
      <span className="tv-series-orb-face">
        <OrbFace display={display} />
      </span>
    </span>
  );
}
