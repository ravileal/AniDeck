import { useState } from 'react';

/**
 * The row's own wait while a write runs (T53) — the one state the screen's actions share.
 *
 * `action` is what the row's central circle and corners read to put the wait on the control that
 * started it (T87): a play wait is not a download wait, and neither is a cancellation.
 */
export type PendingAction = 'watch' | 'download' | 'cancel' | 'monitor';

export interface PendingState {
  key: string;
  phase: 'queuing' | 'waiting' | 'error';
  /** The verb that produced the wait, so every corner reads its own action only. */
  action?: PendingAction;
  message: string;
  /** The sentence under `message` (T53), from the shared failure table. */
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
