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
  onClose: () => void;
}

export function EpisodeFailureModal({
  open,
  code,
  title,
  reason,
  onClose,
}: EpisodeFailureModalProps): ReactElement {
  const sentence = failureSentence(reason);
  const heading = title === undefined || title.trim() === '' ? code : `${code} · ${title.trim()}`;

  return (
    <Modal open={open} title={`Falha em ${code}`} onClose={onClose} maxWidth={520}>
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
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
