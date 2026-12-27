import type { ReactElement } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { EmptyState } from '@ravileal/ui';
import { TvLogsPage } from './tv/TvLogsPage';
import { TvDetailShell } from './tv/TvDetailShell';
import { TvPageHistoryProvider } from './tv/tvPageHistory';
import { TvPlayPage } from './tv/TvPlayPage';
import { TvPreviewPage } from './tv/TvPreviewPage';
import { TvSeasonPage } from './tv/TvSeasonPage';
import { TvShellPage } from './tv/TvShellPage';
import { TvSeriesPage } from './tv/TvSeriesPage';
import { TvShelfPage } from './tv/TvShelfPage';

/**
 * Route table of the shell — TV is now the only front.
 * Desktop routes are removed; TV routes live at root paths:
 * `/` shelf, `/season`, `/series/:id`, `/anilist/:anilistId`, `/play`.
 * The legacy `/tv*` paths redirect to their new equivalents.
 */

/** Catch-all — stays inside the TV shell. */
export function NotFoundPage(): ReactElement {
  return (
    <EmptyState
      title="Página não encontrada"
      description="O endereço não existe ou foi movido."
      action={
        <a className="app-link" href="/">
          Voltar para a estante
        </a>
      }
    />
  );
}

function ShellLayout(): ReactElement {
  return (
    <TvShellPage>
      <Outlet />
    </TvShellPage>
  );
}

function DetailLayout(): ReactElement {
  return (
    <TvDetailShell>
      <Outlet />
    </TvDetailShell>
  );
}

export function AppRoutes(): ReactElement {
  return (
    <TvPageHistoryProvider>
      <Routes>
        <Route element={<ShellLayout />}>
          <Route path="/" element={<TvShelfPage />} />
          <Route path="/season" element={<TvSeasonPage />} />
          <Route path="/logs" element={<TvLogsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>

        <Route element={<DetailLayout />}>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
        </Route>

        {/* /tv alias redirects to / (302) */}
        <Route path="/tv" element={<Navigate to="/" replace />} />
        {/* Legacy /tv/* links redirect to the root routes */}
        <Route path="/tv/season" element={<Navigate to="/season" replace />} />
        <Route path="/tv/series/:id" element={<Navigate to="/series/:id" replace />} />
        <Route
          path="/tv/anilist/:anilistId"
          element={<Navigate to="/anilist/:anilistId" replace />}
        />
        <Route path="/tv/play" element={<Navigate to="/play" replace />} />

        {/* Player page */}
        <Route path="/play" element={<TvPlayPage />} />
      </Routes>
    </TvPageHistoryProvider>
  );
}
