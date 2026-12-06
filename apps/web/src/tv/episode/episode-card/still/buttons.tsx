import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardFocus } from '../types';
import { ActionButton } from './ActionButton';
import { CancelCorner, DeleteCorner, DownloadCorner, MonitorCorner } from './corners';
import { DeleteGlyph } from './glyphs';
import { InfoCorner } from './info';
import type { StillButtonOptions } from './types';

export type { StillButtonOptions };

/** The removal's own marker (T74): non-interactive and wears the ring. */
export function RemovalCorner({
  display,
  focus,
}: {
  display: EpisodeDisplay;
  focus: EpisodeCardFocus;
}): ReactElement {
  return (
    <ActionButton
      className="tv-series-delete"
      ariaLabel={`Excluindo o arquivo de ${display.code}…`}
      onPress={undefined}
      icon={
        <span className="tv-series-delete-glyph-icon">
          <DeleteGlyph />
        </span>
      }
      decoration={{ kind: 'spinner', className: 'tv-series-delete-ring' }}
      disabled
      ariaBusy="true"
      data={{
        'data-tone': 'danger',
        'data-delete-id': display.key,
        'data-delete-focused': focus.subfocus === 'delete' ? 'true' : 'false',
        'data-delete-armed': 'false',
        'data-delete-busy': 'true',
      }}
    />
  );
}

/** One corner, as the row paints it. */
export function StillButton(options: StillButtonOptions): ReactElement | null {
  switch (options.action) {
    case 'download':
      return <DownloadCorner options={options} />;
    case 'retry':
      return null;
    case 'cancel':
      return <CancelCorner options={options} />;
    case 'delete':
      return <DeleteCorner options={options} />;
    case 'info':
      return <InfoCorner options={options} />;
    case 'monitor':
      return <MonitorCorner options={options} />;
    case 'play':
      return null;
  }
}
