import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { episodeActionService } from '../../service/facade';
import type { EpisodeActionSlotSpec } from '../../service/facade';
import type { EpisodeActionState } from '../../service/state';
import type { EpisodeCardHandlers } from '../../types';
import { ActionButton } from '../ActionButton';
import {
  ConfirmGlyph,
  DeleteGlyph,
  DownloadGlyph,
  MonitorOffGlyph,
  MonitorOnGlyph,
  StopGlyph,
} from '../glyphs';
import { InfoGlyph } from '../info';

/**
 * The double-button pair of the media item, painted from the facade (`service/facade.ts`): the primary
 * slot is the card itself — the orb and the row's own click are the play/retry control, so no
 * second play button is ever painted here — and the secondary slot is the one corner button.
 *
 * This component paints only what `getCardConfig` hands it (label, title, ring, `data-*`, class)
 * and presses only through `facade.press('secondary', …)`: no permission, phase, ring or label is
 * decided here. Two paint translations keep the historical media-item DOM intact under the facade's
 * explicit values: the download/cancel busy markers omit the attribute while idle (the facade
 * spells them `'false'`; the monitor and delete corners always carried the explicit flag), and
 * the removal marker carries no `title`, exactly as the removal corner before the facade did.
 * A `watch-pending` row keeps its origin row's corner painted but inert: the origin slot is read
 * back through the facade, while the press still goes out on the real (visual) state and is
 * refused at the facade's border.
 */

export interface DoubleButtonProps {
  state: EpisodeActionState;
  handlers: EpisodeCardHandlers;
}

/** Busy markers the media-item DOM omits while idle on the download and cancel corners. */
const IDLE_OMITTED_BUSY: ReadonlySet<string> = new Set(['data-download-busy', 'data-cancel-busy']);

/** The `data-*` of the historical corner DOM: idle download/cancel busy markers stay absent. */
function paintData(spec: EpisodeActionSlotSpec): Record<string, string | undefined> {
  const data: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(spec.data)) {
    if (value === 'false' && IDLE_OMITTED_BUSY.has(key)) continue;
    data[key] = value;
  }
  return data;
}

/** `aria-busy` likewise: omitted while idle, except on the monitor corner, which always wore it. */
function paintAriaBusy(spec: EpisodeActionSlotSpec): 'true' | 'false' | undefined {
  return spec.ariaBusy === 'false' && spec.action !== 'monitor' ? undefined : spec.ariaBusy;
}

/** The determinate-progress custom property, where the ring already knows its share. */
function paintStyle(spec: EpisodeActionSlotSpec): CSSProperties | undefined {
  return spec.ring.kind === 'progress'
    ? ({ ['--download-progress']: String(spec.ring.percent) } as CSSProperties)
    : undefined;
}

/** The glyph each secondary verb wears, read off the spec (phase and monitored value included). */
function iconFor(spec: EpisodeActionSlotSpec): ReactNode {
  switch (spec.action) {
    case 'download':
      return <DownloadGlyph />;
    case 'cancel': {
      // Armed confirms; pending keeps stop; idle keeps download identity during transfer.
      const icons = { armed: <ConfirmGlyph />, pending: <StopGlyph />, idle: <DownloadGlyph /> };
      return icons[spec.phase];
    }
    case 'delete':
      return spec.phase === 'armed' ? <ConfirmGlyph /> : <DeleteGlyph />;
    case 'info':
      return <InfoGlyph />;
    case 'monitor':
      return spec.data['data-monitor-value'] === 'on' ? <MonitorOffGlyph /> : <MonitorOnGlyph />;
    default:
      return null;
  }
}

/** The removal marker: the one paintable secondary with no verb (`action: null`, liberado). */
const isRemovalMarker = (spec: EpisodeActionSlotSpec): boolean =>
  spec.action === null && spec.mode === 'liberado';

/**
 * The secondary spec to paint: the facade's own, except on a `watch-pending` row, whose corner is
 * its origin row's — read back through the facade on the origin state.
 */
function secondarySpecFor(
  state: EpisodeActionState,
  configSecondary: EpisodeActionSlotSpec,
): EpisodeActionSlotSpec {
  if (state.state !== 'watch-pending' || state.origin === undefined) return configSecondary;
  return episodeActionService.getCardConfig({ ...state, state: state.origin }).secondary;
}

function SecondarySlot({
  spec,
  state,
  handlers,
}: {
  spec: EpisodeActionSlotSpec;
  state: EpisodeActionState;
  handlers: EpisodeCardHandlers;
}): ReactElement | null {
  const { label, className } = spec;
  if (spec.mode === 'ausente' || label === null || className === null) return null;
  const marker = isRemovalMarker(spec);
  return (
    <ActionButton
      className={className}
      ariaLabel={label}
      title={marker ? undefined : spec.title}
      onPress={
        marker
          ? undefined
          : () => {
              episodeActionService.press('secondary', state, handlers);
            }
      }
      icon={
        marker ? (
          <span className="tv-series-delete-glyph-icon">
            <DeleteGlyph />
          </span>
        ) : (
          iconFor(spec)
        )
      }
      decoration={spec.ring}
      disabled={marker || spec.blocked ? true : undefined}
      ariaBusy={paintAriaBusy(spec)}
      data={paintData(spec)}
      style={paintStyle(spec)}
    />
  );
}

/** The two slots of the media-item row: the card is the primary; the secondary corner paints here. */
export function DoubleButton({ state, handlers }: DoubleButtonProps): ReactElement {
  const config = episodeActionService.getCardConfig(state);
  return (
    <SecondarySlot
      spec={secondarySpecFor(state, config.secondary)}
      state={state}
      handlers={handlers}
    />
  );
}
