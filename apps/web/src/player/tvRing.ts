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
 * - `↑` on the bar is a clamp. There is nothing above the bar: the route paints no control up
 *   there (the remote's Voltar is the way out), so the press must not fall through to the
 *   library's `tvUp`, which calls `hideNow()`, paints the chrome away and blurs the ring — exactly
 *   how a viewer loses the focus on a screen that is still playing.
 */

/** The stops the policy owns, by the ids the library paints. */
export const TV_RING_IDS = {
  /** The progress bar. */
  seek: '#pl-seek',
  /** The transport row under the bar (the library's `.pl-controls`). */
  row: '.pl-controls button',
  /** The control the route opens on: the play/pause button. */
  opening: '#pl-play',
  /** The action pills painted above the bar (`#pl-pills`): skip intro / next episode. */
  pills: '.pl-pill',
  /** The two pills, by id: the skip is preferred when both are painted (defeito 7). */
  skipIntro: '#seek-skip-intro',
  nextEpisode: '#seek-next-episode',
} as const;

/**
 * Every stop on the ring: the bar and the transport row. The TV route paints no control above the
 * bar — leaving is the remote's Voltar (`Escape`, webOS' 461), translated by `playerKeyRouting`
 * into the library's own `onClose` — so the ring ends at the bar, not at a button in the corner.
 */
export interface TvRingStops {
  seek: HTMLElement | null;
  /** The visible transport buttons, in painting order. */
  row: HTMLElement[];
  /** The visible action pills above the bar, in painting order (run anime-tracker-ui-v6). */
  pills: HTMLElement[];
}

/**
 * What the host should do with a press:
 *
 * - `focus`: the host moved the ring and owns the key;
 * - `stay`: the key is ours and the ring does not move (a clamp at an edge);
 * - `pass`: not a stop this policy knows — the library is still the owner. There is no `native`
 *   case any more: the only host control that handled its own `Enter` was the way-out button, and
 *   the five stops left are the library's, which handles their presses itself when it gets them.
 */
export type TvRingAction = { kind: 'focus'; to: HTMLElement } | { kind: 'stay' } | { kind: 'pass' };

/** Painted, not merely in the DOM: a zero box or `display: none` is not a stop. */
const painted = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && element.getClientRects().length > 0;

/** The stops as they are painted right now. */
export function readTvRing(host: ParentNode): TvRingStops {
  const seek = host.querySelector<HTMLElement>(TV_RING_IDS.seek);
  return {
    seek: painted(seek) ? seek : null,
    row: [...host.querySelectorAll<HTMLElement>(TV_RING_IDS.row)].filter(painted),
    pills: [...host.querySelectorAll<HTMLElement>(TV_RING_IDS.pills)].filter(painted),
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
  if (active === stops.seek) return seekAction(stops, key);
  if (stops.pills.includes(active as HTMLElement)) return pillAction(stops, key);
  return rowAction(stops, active, key);
}

/**
 * The action the bar hands the ring to on `↑` (run anime-tracker-ui-v6, defeito 7): «Pular abertura»
 * first, «Próximo episódio» when it is the only one painted. `null` — no pill painted — keeps the
 * old clamp.
 */
function actionPill(pills: readonly HTMLElement[]): HTMLElement | null {
  return (
    pills.find((pill) => pill.matches(TV_RING_IDS.skipIntro)) ??
    pills.find((pill) => pill.matches(TV_RING_IDS.nextEpisode)) ??
    null
  );
}

/** A pill is above the bar: `↓` returns to the slider; `↑` and OK stay the library's. */
function pillAction(stops: TvRingStops, key: string): TvRingAction {
  if (key !== 'ArrowDown') return { kind: 'pass' };
  return stops.seek === null ? { kind: 'stay' } : { kind: 'focus', to: stops.seek };
}

/** The progress bar hands the ring to the row on `↓`, and clamps on `↑`. */
function seekAction(stops: TvRingStops, key: string): TvRingAction {
  if (key === 'ArrowDown') {
    const to = nearestTransport(stops.seek as HTMLElement, stops.row);
    return to === null ? { kind: 'stay' } : { kind: 'focus', to };
  }
  /*
   * Run anime-tracker-ui-v6, defeito 7: `↑` on the bar hands the ring to the action pill painted
   * above it («Pular abertura», else «Próximo episódio»). The host used to clamp here, and the clamp
   * ate the one press that reached the verb. With no pill painted the clamp stays: `stay` keeps the
   * library's `tvUp` from hiding the OSD, and leaving is Voltar (Escape/461), which no ring movement
   * can take away.
   */
  if (key === 'ArrowUp') {
    const pill = actionPill(stops.pills);
    return pill === null ? { kind: 'stay' } : { kind: 'focus', to: pill };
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
