import type { ReactElement } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { EmptyState } from '@ravileal/ui';
import { AnimePreviewPage } from './pages/AnimePreviewPage';
import { LibraryPage } from './pages/LibraryPage';
import { QueuePage } from './pages/QueuePage';
import { ScoringGlobalPage } from './pages/ScoringGlobalPage';
import { ScoringPage } from './pages/ScoringPage';
import { SeasonPage } from './pages/SeasonPage';
import { SeriesPage } from './pages/SeriesPage';
import { TvDetailShell } from './tv/TvDetailShell';
import { TvPageHistoryProvider } from './tv/tvPageHistory';
import { TvPlayPage } from './tv/TvPlayPage';
import { TvPreviewPage } from './tv/TvPreviewPage';
import { TvSeasonPage } from './tv/TvSeasonPage';
import { TvShellPage } from './tv/TvShellPage';
import { TvSeriesPage } from './tv/TvSeriesPage';

/**
 * Route table of the shell. T7.1 owns the router and the 404; the library (T7.2), series detail
 * and queue (T7.3) are the real screens mounted below. The 404 stays *inside* the shell, so the
 * header and nav stay visible and a stale bookmark is never a dead end.
 *
 * `/season` (T48) is the Temporada tab, `/tv` (T37) the 10-foot shelf and `/tv/**` its own screens:
 * a television route is a route, never a TV-flavoured desktop page, so the two layouts diverge on
 * purpose (the shelf opens the player on a whole page; the desktop keeps its modal).
 */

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

/*
 * The two detail screens, wrapped once: `TvDetailShell` docks the rail beside them without moving a
 * pixel of the page, and a constant keeps the route table one line per route.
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

export function AppRoutes(): ReactElement {
  return (
    /* S57: the TV session's visit stack lives above the routes — one record, every screen. */
    <TvPageHistoryProvider>
      <Routes>
        <Route path="/" element={<LibraryPage />} />
        <Route path="/series/:id" element={<SeriesPage />} />
        <Route path="/series/:id/scoring" element={<ScoringPage />} />
        <Route path="/season" element={<SeasonPage />} />
        <Route path="/scoring" element={<ScoringGlobalPage />} />
        <Route path="/anilist/:anilistId" element={<AnimePreviewPage />} />
        <Route path="/queue" element={<QueuePage />} />
        <Route path="/tv" element={<TvShellPage />} />
        {/* «Lançamentos» (T51 §3): the cour itself, inside the shell that owns the rail. */}
        <Route
          path="/tv/season"
          element={
            <TvShellPage>
              <TvSeasonPage />
            </TvShellPage>
          }
        />
        {/* The TV's preview (T46 §3) and series screen (T37/F3): the rail over a full-bleed page. */}
        <Route path="/tv/anilist/:anilistId" element={TV_PREVIEW} />
        <Route path="/tv/series/:id" element={TV_SERIES} />
        {/* The player (T38): a route, not an overlay, so the series screen unmounts under it. */}
        <Route path="/tv/play" element={<TvPlayPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </TvPageHistoryProvider>
  );
}
