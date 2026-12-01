import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, Skeleton } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesPageFallbackView } from './seriesView';

/**
 * The screen before it has a series: an invalid id, the first read in flight, a read that failed,
 * or a series that is no longer in the library.
 *
 * Nothing here decides *which* state applies — `seriesPageView` does, in that order — so these are
 * four layouts and one switch, and the back link is written once because three of them offer it.
 */
const backLink = (
  <Link className="app-link" to="/">
    Voltar para a biblioteca
  </Link>
);

export interface SeriesPageFallbackProps {
  view: SeriesPageFallbackView;
  /** Re-runs the series read (`Tentar novamente`). */
  onRetry: () => void;
}

export function SeriesPageFallback({ view, onRetry }: SeriesPageFallbackProps): ReactElement {
  if (view.kind === 'loading') {
    return (
      <div role="status" aria-label="Carregando série" style={{ display: 'grid', gap: 12 }}>
        <Skeleton width="60%" height={28} />
        <Skeleton width="100%" height={140} />
        <Skeleton width="100%" height={240} />
      </div>
    );
  }

  if (view.kind === 'error') {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar a série"
        action={
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Tentar novamente
          </Button>
        }
      >
        {view.error.message}
      </Alert>
    );
  }

  return (
    <EmptyState
      title="Série não encontrada"
      description={
        view.kind === 'invalid'
          ? 'O identificador na URL não é válido.'
          : 'Ela pode ter sido removida da biblioteca.'
      }
      action={backLink}
    />
  );
}
