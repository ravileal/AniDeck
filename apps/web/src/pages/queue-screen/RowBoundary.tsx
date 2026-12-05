import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Alert } from '@ravileal/ui';

/**
 * One row's error boundary.
 *
 * A row renders from a DTO the api sent; one malformed payload (an unknown status, a `null` the
 * mapper did not expect) used to throw during render and take the whole screen with it — React
 * unmounts the tree above the throwing component, so a single bad row blanked the queue. The
 * boundary keeps the blast radius at one row: the fallback takes that row's place and the rows
 * around it keep rendering, which is what lets the user dismiss or retry the one that broke.
 *
 * The copy names no field and quotes no stack: it says the row could not be drawn and that the rest
 * of the list is intact. The error itself goes to `onError` (the page's logger), never to the screen.
 */

export interface RowBoundaryProps {
  children: ReactNode;
  /** Called once per caught render, for the page's own log. */
  onError?: (error: unknown) => void;
  /** What the fallback calls the row, e.g. `S04E08`. */
  label?: string;
}

interface RowBoundaryState {
  failed: boolean;
}

export class RowBoundary extends Component<RowBoundaryProps, RowBoundaryState> {
  override state: RowBoundaryState = { failed: false };

  static getDerivedStateFromError(): RowBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo): void {
    this.props.onError?.(error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const where = this.props.label === undefined ? 'esta linha' : `a linha ${this.props.label}`;
    return (
      <Alert tone="danger" role="alert" title="Não foi possível mostrar esta linha">
        {`O restante da lista continua disponível. Feche e abra a página para tentar ${where} de novo.`}
      </Alert>
    );
  }
}
