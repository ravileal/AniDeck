import type { ReactElement } from 'react';
import { Link, Route, Routes, useParams } from 'react-router-dom';
import { EmptyState } from '@ravileal/ui';

/**
 * Route table of the shell. T7.1 owns the router and the 404; the library (T7.2) and the
 * series/queue screens (T7.3) replace the placeholders below without touching this file's shape.
 *
 * Keeping the 404 *inside* the shell means the header, nav and config badge stay visible and the
 * user can always get back — no dead end on a stale bookmark.
 */

/** `/` — library screen (T7.2). */
export function LibraryPage(): ReactElement {
  return (
    <EmptyState
      title="Nenhuma série na biblioteca"
      description="Adicione um anime pela busca do AniList para começar a acompanhar episódios."
    />
  );
}

/** `/series/:id` — series detail (T7.3). */
export function SeriesPage(): ReactElement {
  const { id } = useParams<{ id: string }>();
  return (
    <EmptyState
      title={`Série #${id ?? '?'}`}
      description="Detalhes, episódios e lançamentos chegam na próxima etapa."
    />
  );
}

/** `/queue` — download queue (T7.3). */
export function QueuePage(): ReactElement {
  return (
    <EmptyState title="Fila vazia" description="Downloads em andamento e falhas aparecem aqui." />
  );
}

/** Catch-all — stays inside the shell. */
export function NotFoundPage(): ReactElement {
  return (
    <EmptyState
      title="Página não encontrada"
      description="O endereço não existe ou foi movido."
      action={
        <Link className="app-link" to="/">
          Voltar para a biblioteca
        </Link>
      }
    />
  );
}

export function AppRoutes(): ReactElement {
  return (
    <Routes>
      <Route path="/" element={<LibraryPage />} />
      <Route path="/series/:id" element={<SeriesPage />} />
      <Route path="/queue" element={<QueuePage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
