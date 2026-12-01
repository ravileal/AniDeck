import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, Skeleton } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { ApiError } from '../../../api/client';

/**
 * The four screens a preview shows instead of a ficha: a bad URL, an entry AniList does not know, a
 * read that failed, and the read still on the wire.
 *
 * Each one is a *sentence plus a way out* (T9.16): a preview that paints nothing is indistinguishable
 * from the app being broken, and the way out is always the library.
 */

/** The way back, as a link (not a button: nothing here writes). */
function BackLink(): ReactElement {
  return (
    <Link className="app-link" to="/">
      Voltar para a biblioteca
    </Link>
  );
}

/** `Anime não encontrado`, with the description the caller's case deserves. */
export function PreviewNotFound({ description }: { description: string }): ReactElement {
  return (
    <EmptyState title="Anime não encontrado" description={description} action={<BackLink />} />
  );
}

/** The api answered with something other than a ficha: the api's own message, and a retry. */
export function PreviewLoadError({
  error,
  onRetry,
}: {
  error: ApiError;
  onRetry: () => void;
}): ReactElement {
  return (
    <Alert
      tone="danger"
      title="Não foi possível carregar o anime"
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

/** The read is in flight: two bars, sized so the screen does not jump when the ficha lands. */
export function PreviewSkeleton(): ReactElement {
  return (
    <div role="status" aria-label="Carregando anime" style={{ display: 'grid', gap: 12 }}>
      <Skeleton width="60%" height={28} />
      <Skeleton width="100%" height={180} />
    </div>
  );
}
