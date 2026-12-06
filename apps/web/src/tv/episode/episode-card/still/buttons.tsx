import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardFocus } from '../types';
import {
  ConfirmGlyph,
  DeleteGlyph,
  DownloadGlyph,
  MonitorOffGlyph,
  MonitorOnGlyph,
  PlayGlyph,
  StopGlyph,
} from './glyphs';
import { CancelRing, cancelRingOf, flag, InfoCorner, progressAttr, progressStyle } from './info';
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
    <button
      type="button"
      className="tv-series-delete"
      data-delete-id={display.key}
      data-delete-focused={focus.subfocus === 'delete' ? 'true' : 'false'}
      data-delete-armed="false"
      data-delete-busy="true"
      disabled
      aria-busy="true"
      tabIndex={-1}
      aria-label={`Excluindo o arquivo de ${display.code}…`}
    >
      <span className="tv-series-delete-glyph-icon">
        <DeleteGlyph />
      </span>
      <span className="tv-series-delete-ring" aria-hidden="true" />
    </button>
  );
}

/** The download corner, `Baixar`: the retry lives on the card's own OK, not in a second button. */
function DownloadCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  // A4/bug 3: the download corner wears the wait ring only for the download it started; play waits on the orb.
  const busy = waiting(focus) && focus.pendingAction === 'download';
  return (
    <button
      type="button"
      className="tv-series-download"
      data-download-id={display.key}
      data-download-focused={focus.subfocus === 'download' ? 'true' : 'false'}
      data-download-busy={flag(busy)}
      aria-busy={flag(busy)}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers.download?.();
      }}
      aria-label={`Baixar ${display.code}`}
    >
      <DownloadGlyph />
      {busy ? <span className="tv-series-download-ring" aria-hidden="true" /> : null}
    </button>
  );
}

/** The cancel corner: the first press asks; the wait (T87) rides the button that started it. */
function CancelCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { state, display, focus, handlers } = options;
  const busy = busyFor({ focus, action: 'cancel' });
  const ring = cancelRingOf({ state, busy });
  return (
    <button
      type="button"
      className="tv-series-cancel"
      data-cancel-id={display.key}
      data-cancel-confirm={focus.confirming === true ? 'true' : 'false'}
      data-cancel-focused={focus.subfocus === 'cancel' ? 'true' : 'false'}
      data-cancel-busy={flag(busy)}
      data-download-busy={flag(ring.indeterminate)}
      data-download-progress={progressAttr(ring.progress)}
      style={progressStyle(ring.progress)}
      aria-busy={flag(ring.indeterminate)}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers.cancel?.();
      }}
      aria-label={`Cancelar o download de ${display.code}${ring.progress === null ? '' : ` · ${ring.progress}%`}`}
      title={`Cancelar o download de ${display.code}${ring.progress === null ? '' : ` · ${ring.progress}%`}`}
    >
      <StopGlyph />
      <CancelRing ring={ring} />
    </button>
  );
}

/** The trash: the first press arms it, the second deletes the file. */
function DeleteCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  const armed = focus.armed === true;
  const series = seriesSuffix(options.seriesTitle);
  return (
    <button
      type="button"
      className="tv-series-delete"
      data-delete-id={display.key}
      data-delete-focused={focus.subfocus === 'delete' ? 'true' : 'false'}
      data-delete-armed={armed ? 'true' : 'false'}
      data-delete-busy="false"
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers.delete?.();
      }}
      aria-label={
        armed
          ? `Confirmar a exclusão do arquivo de ${display.code} · ${display.title}${series}`
          : `Excluir o arquivo de ${display.code} · ${display.title}${series}`
      }
      title={`Excluir o arquivo de ${display.code}${series}`}
    >
      {armed ? <ConfirmGlyph /> : <DeleteGlyph />}
    </button>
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
    <button
      type="button"
      className="tv-series-monitor"
      data-monitor-id={display.key}
      data-monitor-value={monitored ? 'on' : 'off'}
      data-monitor-focused={focus.subfocus === 'monitor' ? 'true' : 'false'}
      data-monitor-busy={busy ? 'true' : 'false'}
      data-monitor-error={failed ? 'true' : undefined}
      aria-busy={busy ? 'true' : 'false'}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers.monitor?.();
      }}
      aria-label={label}
      title={label}
    >
      {monitored ? <MonitorOffGlyph /> : <MonitorOnGlyph />}
      {busy ? <span className="tv-series-monitor-ring" aria-hidden="true" /> : null}
    </button>
  );
}

/** The explicit play corner (A6): downloaded rows show Play and Delete as two buttons. */
function PlayCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  const label = `Assistir ${display.code}`;
  return (
    <button
      type="button"
      className="tv-series-play-corner"
      data-play-id={display.key}
      data-play-focused={focus.subfocus === 'play' ? 'true' : 'false'}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers.play?.();
      }}
      aria-label={label}
      title={label}
    >
      <PlayGlyph />
    </button>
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
      // A6: explicit play button only for file-on-disk rows (play+delete); in-flight keeps card as play.
      if (options.state.kind === 'downloaded' || options.state.kind === 'unanswered') {
        return <PlayCorner options={options} />;
      }
      return null;
  }
}
