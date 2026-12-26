import type { ReactElement } from 'react';
import './tvBackdrop.css';

/**
 * Spec 74 — the settings backdrop of the TV shell.
 *
 * One decorative, non-interactive layer that reuses the `/logs` art (`/brand/logs-backdrop.svg`)
 * with blur and scale so the same brand field carries every shell screen. It sits fixed behind the
 * shell content (z-index -1), outside the masked scroller, and is the effective background on the
 * shelf and season screens (spec 80 removed their per-anime dynamic backdrops). `/series/:id` and
 * `/anilist/:id` keep their own anime backdrops; `/logs` keeps its own unblurred shell background
 * and never mounts this layer.
 */
export function TvBackdrop(): ReactElement {
  return (
    <div
      className="tv-settings-backdrop"
      data-testid="tv-settings-backdrop"
      data-tv-settings-backdrop
      aria-hidden="true"
    />
  );
}

/**
 * The shell's rule for the layer: `/logs` is the canonical settings screen and keeps its own
 * unblurred shell background; every other screen inside `TvShellPage` gets this base layer.
 */
export function TvShellBackdrop({ pathname }: { pathname: string }): ReactElement | null {
  return pathname === '/logs' ? null : <TvBackdrop />;
}
