import type { ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { EmptyState } from '@ravileal/ui';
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
 * Desktop routes (/series/:id, /queue, /scoring, /season, /anilist/:anilistId, /) are removed.
 * TV routes become root routes without the /tv prefix.
 * /tv redirects to / (302).
 */

/** Catch-all — stays inside the shell. */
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

export function AppRoutes(): ReactElement {
  return (
    <TvPageHistoryProvider>
      <Routes>
        {/* Root route: TV shell with shelf as default child */}
        <Route
          path="/"
          element={
            <TvShellPage>
              <TvShelfPage />
            </TvShellPage>
          }
        />
        {/* /tv alias redirects to / */}
        <Route path="/tv" element={<Navigate to="/" replace />} />
        {/* Temporada tab */}
        <Route
          path="/season"
          element={
            <TvShellPage>
              <TvSeasonPage />
            </TvShellPage>
          }
        />
        {/* TV series detail screen */}
        <Route
          path="/series/:id"
          element={
            <TvShellPage>
              <TvDetailShell>
                <TvSeriesPage />
              </TvDetailShell>
            </TvShellPage>
          }
        />
        {/* TV AniList preview screen */}
        <Route
          path="/anilist/:anilistId"
          element={
            <TvShellPage>
              <TvDetailShell>
                <TvPreviewPage />
              </TvDetailShell>
            </TvShellPage>
          }
        />
        {/* Player page */}
        <Route
          path="/play"
          element={
            <TvShellPage>
              <TvPlayPage />
            </TvShellPage>
          }
        />
        {/* 404 - inside TV shell */}
        <Route
          path="*"
          element={
            <TvShellPage>
              <NotFoundPage />
            </TvShellPage>
          }
        />
      </Routes>
    </TvPageHistoryProvider>
  );
}
