/**
 * The player's ring, owned by the host.
 *
 * The library paints the TV chrome and walks it with `handleKey`, but two of its D-pad rules are
 * the ones this screen must not inherit: `↓` on the progress bar falls back to `state.lastControl`
 * (which only exists after *something* was focused) or to the row's first button, and `←`/`→` at
 * the ends of the row wrap around the whole row. Both read as a carousel to a viewer: the ring
 * jumps to a control that is not the one in front of the playhead, and a press at the edge sends it
 * to the opposite edge instead of stopping.
 *
 * So the host decides those few movements itself, before handing the key to the library
 * (`usePlayerKeys` takes this policy as `beforeKey`). The policy only answers for stops it knows:
 * anything else returns `pass`, and the library keeps the authority it documents.
 *
 * The seek row is the reason the policy exists, so its two rules are stated here:
 *
 * - `↓` on the bar goes to the transport control nearest the **bar's own centre**. That is the
 *   deterministic reference available at any moment: the bar's ring is a full-width box, the
 *   playhead is a paint inside it, and the library exposes neither `state.lastControl` nor the
 *   video position. Using the ring's centre means the first `↓` after entering the player and the
 *   first `↓` after a seek both land on the same control, instead of depending on what was focused
 *   before. It is also the band the navigation oracle measures, so the two agree.
 * - `↑` on the bar leaves the OSD for the route's own way out. The library's own `tvUp` calls
 *   `hideNow()` when there is no skip-intro pill: it paints the chrome away and blurs the ring,
 *   which is exactly how a viewer loses the focus on a screen that is still playing.
 */

/** The stops the policy owns, by the ids the library paints. */
export const TV_RING_IDS = {
  /** The progress bar. */
  seek: '#pl-seek',
  /** The transport row under the bar (the library's `.pl-controls`). */
  row: '.pl-controls button',
  /** The route's own way out, painted by `TvPlayPage` above the library's subtree. */
  exit: '#tv-play-exit',
  /** The control the route opens on: the play/pause button. */
  opening: '#pl-play',
} as const;

export interface TvRingStops {
  seek: HTMLElement | null;
  /** The visible transport buttons, in painting order. */
  row: HTMLElement[];
  exit: HTMLElement | null;
}

/**
 * What the host should do with a press:
 *
 * - `focus`: the host moved the ring and owns the key;
 * - `stay`: the key is ours and the ring does not move (a clamp at an edge);
 * - `native`: the focused element handles the key itself (a button's own `Enter`), and the player
 *   must not see it;
 * - `pass`: not a stop this policy knows — the library is still the owner.
 */
export type TvRingAction =
  { kind: 'focus'; to: HTMLElement } | { kind: 'stay' } | { kind: 'native' } | { kind: 'pass' };

/** Painted, not merely in the DOM: a zero box or `display: none` is not a stop. */
const painted = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && element.getClientRects().length > 0;

/** The stops as they are painted right now. */
export function readTvRing(host: ParentNode, exit: HTMLElement | null): TvRingStops {
  const seek = host.querySelector<HTMLElement>(TV_RING_IDS.seek);
  return {
    seek: painted(seek) ? seek : null,
    row: [...host.querySelectorAll<HTMLElement>(TV_RING_IDS.row)].filter(painted),
    // The route paints the way out exactly when the player is mountable, and it has no collapsed
    // state: unlike the library's chrome, there is no frame where it exists and cannot be seen.
    exit,
  };
}

/**
 * The transport control nearest the bar's centre band. Row order breaks ties, so a layout where
 * two buttons are equidistant still has one deterministic destination.
 */
export function nearestTransport(
  seek: HTMLElement,
  row: readonly HTMLElement[],
): HTMLElement | null {
  if (row.length === 0) return null;
  const seekBox = seek.getBoundingClientRect();
  const centre = seekBox.left + seekBox.width / 2;
  let best: HTMLElement | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const control of row) {
    const box = control.getBoundingClientRect();
    const distance = Math.abs(box.left + box.width / 2 - centre);
    if (distance < bestDistance) {
      best = control;
      bestDistance = distance;
    }
  }
  return best;
}

/** The decision for one press, from the stops as painted and the current active element. */
export function tvRingAction(
  stops: TvRingStops,
  active: Element | null,
  key: string,
): TvRingAction {
  if (active === null) return { kind: 'pass' };
  if (active === stops.exit) return exitAction(stops, key);
  if (active === stops.seek) return seekAction(stops, key);
  return rowAction(stops, active, key);
}

/** The way out is a real button in the top-right corner. */
function exitAction(stops: TvRingStops, key: string): TvRingAction {
  // `Enter`/`Space` belong to the button itself, never to the player's play-pause.
  if (key === 'Enter' || key === ' ') return { kind: 'native' };
  if (key === 'ArrowDown') {
    return stops.seek === null ? { kind: 'stay' } : { kind: 'focus', to: stops.seek };
  }
  // Nothing above it or beside it: the corner clamps. Everything else (back, play-pause, seek)
  // still belongs to the library.
  return key === 'ArrowUp' || key === 'ArrowLeft' || key === 'ArrowRight'
    ? { kind: 'stay' }
    : { kind: 'pass' };
}

/** The progress bar hands the ring to the row on `↓` and to the way out on `↑`. */
function seekAction(stops: TvRingStops, key: string): TvRingAction {
  if (key === 'ArrowDown') {
    const to = nearestTransport(stops.seek as HTMLElement, stops.row);
    return to === null ? { kind: 'stay' } : { kind: 'focus', to };
  }
  if (key === 'ArrowUp') {
    return stops.exit === null ? { kind: 'stay' } : { kind: 'focus', to: stops.exit };
  }
  // `←`/`→` are the library's seek, not a ring move.
  return { kind: 'pass' };
}

/** The row is a line, not a carousel: the ends clamp, like every other TV region. */
function rowAction(stops: TvRingStops, active: Element, key: string): TvRingAction {
  const index = stops.row.indexOf(active as HTMLElement);
  if (index === -1) return { kind: 'pass' };
  if (key === 'ArrowLeft' && index === 0) return { kind: 'stay' };
  if (key === 'ArrowRight' && index === stops.row.length - 1) return { kind: 'stay' };
  return { kind: 'pass' };
}
