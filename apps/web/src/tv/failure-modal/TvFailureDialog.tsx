import { useEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react';
import { failureSentence } from '../../pages/components/failureReason';
import { useDialogRing } from '../focus/useDialogRing';
import { TV_DIALOG_ATTRIBUTE } from '../focus/tvDialog';

/**
 * The failure's dialog on the television (T85), operable with the remote.
 *
 * The desktop opens a kit `Modal`, whose buttons a mouse finds. A sofa has no mouse, so this is a
 * dialog with a **ring of its own**: it takes the focus the frame it opens, `←`/`→` walk its
 * buttons and wrap, `OK` presses the one under the ring, and `Voltar` (Escape / 461) closes it. The
 * screen's own key listeners stand down while the press starts inside `[data-tv-dialog]`
 * (`isInsideTvDialog`), so walking this box never moves the season behind it.
 *
 * The sentence is the api's reason (`failureSentence`): a known code is translated, an unknown one is
 * quoted, and an absent one says the server did not say — never a generic "algo deu errado".
 */

export interface TvFailureDialogProps {
  /** `S01E03`, printed in the dialog's title. */
  code: string;
  /** The episode's own name, when the api has one. */
  title?: string;
  /** `download.lastError`, `download.prepareError` or `playback.reason`, verbatim. */
  reason: string | null;
  /** Offers the retry beside "Fechar"; absent when another attempt cannot change the outcome. */
  onRetry?: () => void;
  onClose: () => void;
}

/** The key a press maps to, or `null` when the dialog has nothing to do with it. */
const intentOf = (key: string): 'next' | 'previous' | 'press' | 'close' | null => {
  if (key === 'ArrowRight' || key === 'ArrowDown') return 'next';
  if (key === 'ArrowLeft' || key === 'ArrowUp') return 'previous';
  if (key === 'Enter' || key === ' ') return 'press';
  if (key === 'Escape' || key === 'GoBack') return 'close';
  return null;
};

export function TvFailureDialog({
  code,
  title,
  reason,
  onRetry,
  onClose,
}: TvFailureDialogProps): ReactElement {
  const retryable = onRetry !== undefined;
  const ring = useDialogRing(retryable ? 2 : 1);
  const panelRef = useRef<HTMLDivElement | null>(null);
  /**
   * Where the focus was before the dialog took it (captured on the first render, before the ring
   * moves it): closing gives it back, so `Voltar` lands on the corner that opened the dialog.
   */
  const opener = useRef<Element | null>(document.activeElement);

  useEffect(
    () => () => {
      if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
    },
    [],
  );

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const intent = intentOf(event.key);
    if (intent === null) return;
    // The press belongs to the dialog: the screen behind it must not also act on it.
    event.preventDefault();
    event.stopPropagation();
    if (intent === 'close') onClose();
    else if (intent === 'next') ring.move(1);
    else if (intent === 'previous') ring.move(-1);
    else {
      const buttons = panelRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [];
      buttons[ring.index]?.click();
    }
  };

  return (
    <div className="tv-dialog-scrim">
      <div
        className="tv-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tv-failure-title"
        {...{ [TV_DIALOG_ATTRIBUTE]: 'true' }}
        ref={panelRef}
        onKeyDown={onKeyDown}
      >
        <p className="tv-dialog-eyebrow">Falha em {code}</p>
        <h2 className="tv-dialog-title" id="tv-failure-title">
          {title ?? code}
        </h2>
        <p className="tv-dialog-body" data-failure-reason>
          {failureSentence(reason)}
        </p>
        <div className="tv-dialog-actions">
          {onRetry === undefined ? null : (
            <button
              type="button"
              className="tv-dialog-action"
              data-tv-card
              data-dialog-action="retry"
              data-focused={ring.index === 0 ? 'true' : 'false'}
              ref={ring.register(0)}
              onClick={onRetry}
            >
              Tentar novamente
            </button>
          )}
          <button
            type="button"
            className="tv-dialog-action"
            data-tv-card
            data-dialog-action="close"
            data-focused={ring.index === (retryable ? 1 : 0) ? 'true' : 'false'}
            ref={ring.register(retryable ? 1 : 0)}
            onClick={onClose}
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
