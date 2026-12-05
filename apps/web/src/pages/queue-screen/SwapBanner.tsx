import type { ReactElement } from 'react';
import { Alert, Button } from '@ravileal/ui';

/**
 * The swap banner (T28.4): one line about the last 24 h, dismissible for the session, opening the
 * chain of the newest swap. The sentence is derived in `swapBanner.ts`; this only draws it.
 */
export interface SwapBannerProps {
  text: string;
  onDismiss: () => void;
  onHistory: () => void;
}

export function SwapBanner({ text, onDismiss, onHistory }: SwapBannerProps): ReactElement {
  return (
    <Alert
      tone="info"
      role="status"
      title="Troca de torrent"
      onDismiss={onDismiss}
      dismissLabel="Fechar aviso"
      action={
        <Button variant="secondary" size="sm" onClick={onHistory}>
          Ver histórico
        </Button>
      }
    >
      {text}
    </Alert>
  );
}
