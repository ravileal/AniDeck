import type { AriaRole, ReactElement, ReactNode } from 'react';
import { Alert, Button } from '@ravileal/ui';
import type { ApiError } from '../../../api/client';

/**
 * The state envelope of the library grid: the read's error, then the grid in whichever state it
 * is in, decided here, in the order the screen reads them.
 *
 * The error is **not** one of the states: it is an alert *above* the grid, because a failed read
 * must never erase the rows the user was already reading. What the error changes is only whether
 * an empty list is painted at all — with a failed read, "nothing here" would be a claim the page
 * cannot make.
 */

/**
 * The two states in which the grid earns its place on screen. A failed first read is neither: the
 * alert speaks alone, and the envelope renders no grid at all.
 */
export type ResultsState = 'loading' | 'settled';

/** What each state announces: the wrapper's role and the name a screen reader hears. */
const STATE_SHELL: Record<ResultsState, { role: AriaRole; label: string }> = {
  loading: { role: 'status', label: 'Carregando biblioteca' },
  settled: { role: 'group', label: 'Séries acompanhadas' },
};

export interface ResultsEnvelopeProps {
  /** The library read is in flight. */
  loading: boolean;
  error: ApiError | null;
  /** The list the grid would draw holds no series right now. */
  isEmpty: boolean;
  onRetry: () => void;
  /** The grid, drawn for the state the envelope settled on. */
  children: (state: ResultsState) => ReactNode;
}

export interface ResultsErrorProps {
  error: ApiError;
  onRetry: () => void;
}

/** The failed read, retried in place: the rows behind the alert stay readable. */
function ResultsError({ error, onRetry }: ResultsErrorProps): ReactElement {
  return (
    <Alert
      tone="danger"
      title="Não foi possível carregar a biblioteca"
      action={
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Tentar novamente
        </Button>
      }
    >
      {error.message}
    </Alert>
  );
}

export function ResultsEnvelope({
  loading,
  error,
  isEmpty,
  onRetry,
  children,
}: ResultsEnvelopeProps): ReactElement {
  const initialLoading = loading && isEmpty && error === null;
  const settled = !isEmpty || (error === null && !loading);
  const state: ResultsState | null = initialLoading ? 'loading' : settled ? 'settled' : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error === null ? null : <ResultsError error={error} onRetry={onRetry} />}

      {state === null ? null : (
        <div role={STATE_SHELL[state].role} aria-label={STATE_SHELL[state].label}>
          {children(state)}
        </div>
      )}
    </div>
  );
}
