import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import { orbKind, orbLabel, OrbSurface } from './info';

/**
 * The circle on a media item (S2, pedido 5): the view only. Its face, its spoken sentence and the ring
 * elements live in `info.tsx` (T87), which is also where the failure's retry arrow is.
 */
export function EpisodeOrbView({
  display,
  playBusy = false,
  retry = false,
}: {
  display: EpisodeDisplay;
  playBusy?: boolean;
  retry?: boolean;
}): ReactElement {
  const downloading = display.downloadingOrb && !retry;
  return (
    <OrbSurface
      display={display}
      retry={retry}
      playBusy={playBusy}
      downloading={downloading}
      percent={display.ringPercent}
      label={orbLabel({ display, retry, playBusy, downloading })}
      kind={orbKind({ display, retry, downloading })}
    />
  );
}
