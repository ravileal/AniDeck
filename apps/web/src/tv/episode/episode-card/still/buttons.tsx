import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardFocus } from '../types';
import { ConfirmGlyph, DeleteGlyph, DownloadGlyph, StopGlyph } from './glyphs';
import {
  CancelRing,
  cancelRingOf,
  flag,
  InfoCorner,
  progressAttr,
  progressStyle,
  RetryGlyph,
} from './info';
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
  action: 'download' | 'cancel';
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

/** The download corner, shared by `Baixar` and `Tentar de novo` — same slot, different glyph. */
function DownloadCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  const retry = options.action === 'retry';
  const busy = busyFor({ focus, action: 'download' });
  return (
    <button
      type="button"
      className="tv-series-download"
      data-download-id={display.key}
      data-retry={flag(retry)}
      data-download-focused={focus.subfocus === 'download' ? 'true' : 'false'}
      data-download-busy={flag(busy)}
      aria-busy={flag(busy)}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers[options.action]?.();
      }}
      aria-label={retry ? `Tentar de novo ${display.code}` : `Baixar ${display.code}`}
    >
      {retry ? <RetryGlyph /> : <DownloadGlyph />}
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
      aria-label={`Cancelar o download de ${display.code}`}
      title={`Cancelar o download de ${display.code}`}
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

/** One corner, as the row paints it. `play` is the still's own OK, so it adds no button. */
export function StillButton(options: StillButtonOptions): ReactElement | null {
  switch (options.action) {
    case 'download':
    case 'retry':
      return <DownloadCorner options={options} />;
    case 'cancel':
      return <CancelCorner options={options} />;
    case 'delete':
      return <DeleteCorner options={options} />;
    case 'info':
      return <InfoCorner options={options} />;
    case 'play':
      // The still itself is the play control (T40 §1): a second button would be two targets.
      return null;
  }
}
