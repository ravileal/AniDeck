import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardFocus } from '../types';
import { ActionButton, flag } from './ActionButton';
import { ConfirmActionButton } from './ConfirmActionButton';
import {
  ConfirmGlyph,
  DeleteGlyph,
  DownloadGlyph,
  MonitorOffGlyph,
  MonitorOnGlyph,
  StopGlyph,
} from './glyphs';
import { CancelRing, cancelRingOf, InfoCorner, progressAttr, progressStyle } from './info';
import type { StillButtonOptions } from './types';

export type { StillButtonOptions };

/**
 * The still's corners — one button per verb the action table granted. This file is a **label table**
 * and a paint table, never a decision: the verbs come from `actionsFor`, the entered corner from
 * `useRowSubfocus`, and every wait from `focus.pending`/`focus.pendingAction` (T87).
 */

/** ` · Série` — the trash's own sentence names the series after the episode's code. */
const seriesSuffix = (seriesTitle: string | undefined): string =>
  seriesTitle === undefined ? '' : ` · ${seriesTitle}`;

/** The two phases whose wait belongs to the control that was just pressed. */
const waiting = (focus: EpisodeCardFocus): boolean =>
  focus.pending === 'queuing' || focus.pending === 'waiting';

/** T87: each control reads only the action it started; a play wait never lights a corner. */
const busyFor = ({
  focus,
  action,
}: {
  focus: EpisodeCardFocus;
  action: 'download' | 'cancel' | 'monitor';
}): boolean => waiting(focus) && focus.pendingAction === action;

/**
 * The removal's own marker (T74): the file is already gone halfway through the read, so the control
 * that carries the wait cannot come from the action table — it is non-interactive and wears the ring.
 */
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

/** The download corner, `Baixar`: the retry lives on the card's own OK, not in a second button. */
function DownloadCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  // A4/bug 3: the download corner wears the wait ring only for the download it started; play waits on the orb.
  const busy = waiting(focus) && focus.pendingAction === 'download';
  return (
    <ActionButton
      className="tv-series-download"
      ariaLabel={`Baixar ${display.code}`}
      onPress={handlers.download}
      icon={<DownloadGlyph />}
      decoration={
        busy ? { kind: 'spinner', className: 'tv-series-download-ring' } : { kind: 'none' }
      }
      ariaBusy={flag(busy)}
      data={{
        'data-tone': 'default',
        'data-download-id': display.key,
        'data-download-focused': focus.subfocus === 'download' ? 'true' : 'false',
        'data-download-busy': flag(busy),
      }}
    />
  );
}

/** The cancel corner: the first press asks; the wait (T87) rides the button that started it. */
function CancelCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { state, display, focus, handlers } = options;
  const confirming = focus.confirming === true;
  const busy = busyFor({ focus, action: 'cancel' });
  const ring = cancelRingOf({ state, busy, confirming });
  const label = `Cancelar o download de ${display.code}${ring.progress === null ? '' : ` · ${ring.progress}%`}`;
  const data = {
    'data-tone': confirming || busy ? 'danger' : 'default',
    'data-cancel-id': display.key,
    'data-cancel-confirm': confirming ? 'true' : 'false',
    'data-cancel-focused': focus.subfocus === 'cancel' ? 'true' : 'false',
    'data-cancel-busy': flag(busy),
    'data-download-busy': flag(ring.indeterminate),
    'data-download-progress': progressAttr(ring.progress),
  };
  const shared = {
    className: 'tv-series-cancel',
    ariaLabel: label,
    title: label,
    onPress: handlers.cancel,
    icon: <StopGlyph />,
    decoration: <CancelRing ring={ring} />,
    ariaBusy: flag(ring.indeterminate),
    style: progressStyle(ring.progress),
    data,
  };
  return (
    <ConfirmActionButton
      phase={busy ? 'pending' : confirming ? 'armed' : 'idle'}
      idle={shared}
      armed={shared}
      pending={shared}
    />
  );
}

/** The trash: the first press arms it, the second deletes the file. */
function DeleteCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  const armed = focus.armed === true;
  const series = seriesSuffix(options.seriesTitle);
  const data = {
    'data-tone': armed ? 'danger' : 'default',
    'data-delete-id': display.key,
    'data-delete-focused': focus.subfocus === 'delete' ? 'true' : 'false',
    'data-delete-armed': armed ? 'true' : 'false',
    'data-delete-busy': 'false',
  };
  return (
    <ConfirmActionButton
      phase={armed ? 'armed' : 'idle'}
      idle={{
        className: 'tv-series-delete',
        ariaLabel: `Excluir o arquivo de ${display.code} · ${display.title}${series}`,
        title: `Excluir o arquivo de ${display.code}${series}`,
        onPress: handlers.delete,
        icon: <DeleteGlyph />,
        data,
      }}
      armed={{
        className: 'tv-series-delete',
        ariaLabel: `Confirmar a exclusão do arquivo de ${display.code} · ${display.title}${series}`,
        title: `Excluir o arquivo de ${display.code}${series}`,
        onPress: handlers.delete,
        icon: <ConfirmGlyph />,
        data,
      }}
      pending={{
        className: 'tv-series-delete',
        ariaLabel: `Excluindo o arquivo de ${display.code}…`,
        title: `Excluir o arquivo de ${display.code}${series}`,
        onPress: undefined,
        icon: <DeleteGlyph />,
        decoration: { kind: 'spinner', className: 'tv-series-delete-ring' },
        disabled: true,
        ariaBusy: 'true',
        data: { ...data, 'data-delete-busy': 'true' },
      }}
    />
  );
}

/**
 * The future episode's monitoring toggle: one corner, two distinct faces. `monitored=false` offers
 * the eye-with-plus (add); `monitored=true` the struck eye (remove). The state of the write lives on
 * the control itself — a turning ring while the PATCH is on the wire, and the error tone after it.
 */
function MonitorCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { state, display, focus, handlers } = options;
  const monitored = state.kind === 'upcoming' && state.monitored === true;
  const busy = busyFor({ focus, action: 'monitor' });
  const failed = focus.pending === 'error' && focus.pendingAction === 'monitor';
  const label = monitored ? `Parar de monitorar ${display.code}` : `Monitorar ${display.code}`;
  return (
    <ActionButton
      className="tv-series-monitor"
      ariaLabel={label}
      title={label}
      onPress={handlers.monitor}
      icon={monitored ? <MonitorOffGlyph /> : <MonitorOnGlyph />}
      decoration={
        busy ? { kind: 'spinner', className: 'tv-series-monitor-ring' } : { kind: 'none' }
      }
      ariaBusy={busy ? 'true' : 'false'}
      data={{
        'data-tone': failed ? 'danger' : 'default',
        'data-monitor-id': display.key,
        'data-monitor-value': monitored ? 'on' : 'off',
        'data-monitor-focused': focus.subfocus === 'monitor' ? 'true' : 'false',
        'data-monitor-busy': busy ? 'true' : 'false',
        'data-monitor-error': failed ? 'true' : undefined,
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
      // The still's own OK is the retry (the failure's big circle): a corner would be a second one.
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
      // The still itself is the play control (T40 §1): a second button would be two targets.
      return null;
  }
}
