import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardFocus } from '../types';
import { ConfirmGlyph, DeleteGlyph, DownloadGlyph, StopGlyph } from './glyphs';
import { InfoCorner } from './info';
import type { StillButtonOptions } from './types';

export type { StillButtonOptions };

/**
 * The still's corners — one button per verb the action table granted, painted in the words the TV
 * already shipped.
 *
 * This file is a **label table**, not a decision: which verbs exist was answered by `actionsFor`,
 * and which of them is entered was answered by `useRowSubfocus`; nothing here reads the state to
 * decide what to paint.
 */

/** ` · Série` — the trash's own sentence names the series after the episode's code. */
const seriesSuffix = (seriesTitle: string | undefined): string =>
  seriesTitle === undefined ? '' : ` · ${seriesTitle}`;

/**
 * The removed row's own mark (T85): it says `removido` and offers no press. The old band carried a
 * `desfazer` inside it, which re-downloaded the episode — a new download sold as an undo.
 */
export function RemovalBand(): ReactElement {
  return (
    <span className="tv-series-removal-band" data-tv-removal-band>
      removido
    </span>
  );
}

/**
 * The removal's own marker (T74): the file is already gone halfway through the read, so the control
 * that carries the wait cannot come from the action table — it is non-interactive and wears the ring
 * in its border.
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

/** T86: the two phases whose wait belongs to the corner that was just pressed. */
const waitingOnQueue = (focus: StillButtonOptions['focus']): boolean =>
  focus.pending === 'queuing' || focus.pending === 'waiting';

/** The download corner, shared by `Baixar` and `Tentar de novo` (the same slot, the same glyph). */
function DownloadCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  const retry = options.action === 'retry';
  // T86: the queue's wait lives in the corner that was just pressed, not 16 px away in the meta.
  const busy = waitingOnQueue(focus);
  return (
    <button
      type="button"
      className="tv-series-download"
      data-download-id={display.key}
      data-retry={retry ? 'true' : undefined}
      data-download-focused={focus.subfocus === 'download' ? 'true' : 'false'}
      data-download-busy={busy || undefined}
      aria-busy={busy || undefined}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers[options.action]?.();
      }}
      aria-label={retry ? `Tentar de novo ${display.code}` : `Baixar ${display.code}`}
    >
      <DownloadGlyph />
      {busy ? <span className="tv-series-download-ring" aria-hidden="true" /> : null}
    </button>
  );
}

/** The cancel corner: the first press asks, and the card prints its question. */
function CancelCorner({ options }: { options: StillButtonOptions }): ReactElement {
  const { display, focus, handlers } = options;
  return (
    <button
      type="button"
      className="tv-series-cancel"
      data-cancel-id={display.key}
      data-cancel-confirm={focus.confirming === true ? 'true' : 'false'}
      data-cancel-focused={focus.subfocus === 'cancel' ? 'true' : 'false'}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        handlers.cancel?.();
      }}
      aria-label={`Cancelar o download de ${display.code}`}
      title={`Cancelar o download de ${display.code}`}
    >
      <StopGlyph />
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
      // The still itself is the play control (T40 §1): a second button for it would be two targets.
      return null;
  }
}
