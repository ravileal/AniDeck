import type { ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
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

/*
 * The two detail screens, wrapped once: `TvDetailShell` docks the bar beside them without
 * moving a pixel of the page (they own the full viewport).
 */
const TV_PREVIEW = (
  <TvDetailShell>
    <TvPreviewPage />
  </TvDetailShell>
);
const TV_SERIES = (
  <TvDetailShell>
    <TvSeriesPage />
  </TvDetailShell>
);
const TV_LOGS = (
  <TvShellPage>
    <TvLogsPage />
  </TvShellPage>
);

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
        <Route path="/series/:id" element={TV_SERIES} />
        {/* TV AniList preview screen */}
        <Route path="/anilist/:anilistId" element={TV_PREVIEW} />
        <Route path="/logs" element={TV_LOGS} />
        {/* Player page */}
        <Route path="/play" element={<TvPlayPage />} />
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
