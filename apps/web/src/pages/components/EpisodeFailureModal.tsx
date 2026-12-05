import { useRef } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, Modal } from '@ravileal/ui';
import { failureCode, failureSentence } from './failureReason';

/**
 * Why an episode failed, in a modal (T85, card order §3).
 *
 * The row can only afford one word (`Falhou`) and one control where the player used to be. The
 * **info** button opens this: the api's own reason, translated by `failureReason.ts`, and a way out.
 * The dialog **only explains** — the attempt that can change the outcome is the row's own
 * `Tentar novamente`, so no second copy of it lives here and the keyboard lands on the close.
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
  // Closing is the only action the dialog has, so it is where a keyboard lands.
  const closeRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Modal
      open={open}
      title={`Falha em ${code}`}
      onClose={onClose}
      maxWidth={520}
      closeLabel="Fechar o aviso de falha"
      initialFocusRef={closeRef}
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
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button ref={closeRef} variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
