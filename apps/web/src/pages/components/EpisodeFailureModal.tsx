import { useRef } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, Modal } from '@ravileal/ui';
import { failureCode, failureSentence } from './failureReason';

/**
 * Why an episode failed, in a modal (T85).
 *
 * The row can only afford one word (`Falhou`) and one control where the player used to be. The
 * **info** button opens this: the api's own reason, translated by `failureReason.ts`, and the verb
 * that can still change the outcome (`Tentar novamente`, which the row already carries — here it
 * is also the way out of the dialog after reading the cause).
 *
 * The action is the row's own handler, handed down by the cell: this component never calls the api
 * itself, so a press here and a press on the row are the same request. It is the dialog's primary
 * action and takes the focus on open; `Fechar` stays as the way out without another attempt.
 *
 * The code itself never becomes the sentence: it rides `data-failure-code`, which is where a log or
 * a test reads it. An api that sent no reason is said out loud instead of being papered over with a
 * generic "algo deu errado".
 */

export interface EpisodeFailureModalProps {
  open: boolean;
  /** `S01E03`, the row the reason belongs to. */
  code: string;
  /** The episode's own name, when the api has one. */
  title?: string;
  /** `download.lastError`, `download.prepareError` or `playback.reason`, verbatim; `null` if none. */
  reason: string | null;
  /** The retry the row's own control runs; absent when this failure has no such verb. */
  onRetry?: () => void;
  onClose: () => void;
}

export function EpisodeFailureModal({
  open,
  code,
  title,
  reason,
  onRetry,
  onClose,
}: EpisodeFailureModalProps): ReactElement {
  const sentence = failureSentence(reason);
  const heading = title === undefined || title.trim() === '' ? code : `${code} · ${title.trim()}`;
  // The action, not the way out, is where a keyboard lands: it is what the sentence below promises.
  const retryRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Modal
      open={open}
      title={`Falha em ${code}`}
      onClose={onClose}
      maxWidth={520}
      closeLabel="Fechar o aviso de falha"
      initialFocusRef={retryRef}
    >
      <div
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        data-failure-modal
        data-failure-code={failureCode(reason) ?? 'none'}
      >
        <p style={{ margin: 0, fontWeight: 600 }}>{heading}</p>
        <Alert tone="danger" title="O que aconteceu">
          {/* The sentence is the api's reason, never a generic one: it is the whole point. */}
          <span data-failure-reason>{sentence}</span>
        </Alert>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--ui-text-2)' }}>
          Tentar novamente pede o episódio outra vez; se o motivo continuar, ele volta aqui.
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          {onRetry === undefined ? null : (
            <Button
              ref={retryRef}
              variant="primary"
              size="sm"
              data-failure-retry="true"
              onClick={onRetry}
            >
              Tentar novamente
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
