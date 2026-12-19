import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface LogsErrorBoundaryProps {
  children: ReactNode;
}

interface LogsErrorBoundaryState {
  failed: boolean;
}

/** Keeps a render failure inside the logs screen from taking the TV shell down. */
export class LogsErrorBoundary extends Component<LogsErrorBoundaryProps, LogsErrorBoundaryState> {
  override state: LogsErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): LogsErrorBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // The fallback below is the visible report; nothing is written to a local log buffer.
  }

  private readonly reset = (): void => {
    this.setState({ failed: false });
  };

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="tv-logs tv-logs--fallback" role="alert">
        <h1 className="tv-logs-title">Logs do Sistema</h1>
        <p className="tv-logs-fallback-text">Não foi possível exibir os logs.</p>
        <button type="button" className="tv-logs-action" onClick={this.reset}>
          Tentar novamente
        </button>
      </section>
    );
  }
}
