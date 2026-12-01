import { useState } from 'react';

/**
 * The row's own line while a write runs (T53), and the one state the screen's actions share.
 *
 * It lives apart from the actions because two hooks write it — the "assistir enquanto baixa" wait
 * and the removal's failure — and one of them is created before the other. `key` is the row that
 * asked, so only that row paints the spinner or the sentence.
 */
export interface PendingState {
  key: string;
  phase: 'queuing' | 'waiting' | 'error';
  message: string;
  /**
   * The sentence under `message` (T53): the reason the shared failure table carries, so a 409 that
   * names a blocklist reason or a busy queue prints *that* instead of one blanket sentence.
   */
  detail?: string | null;
}

/** The state, and nothing else: a `useState` with a name, so both writers agree on its shape. */
export interface PendingLine {
  pending: PendingState | null;
  setPending: (state: PendingState | null) => void;
}

export function usePendingState(): PendingLine {
  const [pending, setPending] = useState<PendingState | null>(null);
  return { pending, setPending };
}
