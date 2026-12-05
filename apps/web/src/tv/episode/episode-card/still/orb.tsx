import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import { orbKind, orbLabel, OrbSurface } from './info';

/**
 * The circle on a still (S2, pedido 5): the view only. Its face, its spoken sentence and the ring
 * elements live in `info.tsx` (T87), which is also where the failure's `i` and the retry glyph are.
 */
export function EpisodeOrbView({
  display,
  playBusy = false,
  info = false,
}: {
  display: EpisodeDisplay;
  playBusy?: boolean;
  info?: boolean;
}): ReactElement {
  const downloading = display.downloadingOrb && !info;
  return (
    <OrbSurface
      display={display}
      info={info}
      playBusy={playBusy}
      downloading={downloading}
      percent={display.ringPercent}
      label={orbLabel({ display, info, playBusy, downloading })}
      kind={orbKind({ display, info, downloading })}
    />
  );
}
