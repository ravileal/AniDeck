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
import { TvPlayPage } from './tv/TvPlayPage';
import { TvPreviewPage } from './tv/TvPreviewPage';
import { TvSeasonPage } from './tv/TvSeasonPage';
import { TvShellPage } from './tv/TvShellPage';
import { TvSeriesPage } from './tv/TvSeriesPage';

/**
 * Route table of the shell. T7.1 owns the router and the 404; the library (T7.2), series detail
 * and queue (T7.3) are the real screens mounted below.
 *
 * Keeping the 404 *inside* the shell means the header, nav and config badge stay visible and the
 * user can always get back — no dead end on a stale bookmark.
 *
 * `/season` (T48) is the Temporada tab: current cour airing today plus the next one, both read-only
 * discoveries that only open the preview or add through the api's explicit `mode`.
 *
 * `/tv` (T37) is the 10-foot shelf: its own route instead of a TV-flavoured library, so the desktop
 * screens are untouched and the two layouts can diverge on purpose (the shelf opens the player on a
 * whole page; the desktop keeps its modal).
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

export function AppRoutes(): ReactElement {
  return (
    <Routes>
      <Route path="/" element={<LibraryPage />} />
      <Route path="/series/:id" element={<SeriesPage />} />
      <Route path="/series/:id/scoring" element={<ScoringPage />} />
      <Route path="/season" element={<SeasonPage />} />
      <Route path="/scoring" element={<ScoringGlobalPage />} />
      <Route path="/anilist/:anilistId" element={<AnimePreviewPage />} />
      <Route path="/queue" element={<QueuePage />} />
      <Route path="/tv" element={<TvShellPage />} />
      {/*
        «Lançamentos» (T51 §3): the cour itself, inside the same shell so the rail stays on screen
        and the viewer never loses the way back to the library.
      */}
      <Route
        path="/tv/season"
        element={
          <TvShellPage>
            <TvSeasonPage />
          </TvShellPage>
        }
      />
      {/*
        The TV's search preview (T46 §3): a `/tv/**` route, so the shelf's OK never drops the viewer
        into the desktop layout on the way to adding an anime.
      */}
      <Route path="/tv/anilist/:anilistId" element={<TvPreviewPage />} />
      {/* The TV's own series screen (T37/F3): the desktop's `/series/:id` stays untouched. */}
      <Route path="/tv/series/:id" element={<TvSeriesPage />} />
      {/*
        The player, mounted in this app instead of another origin (T38). Its own route and not an
        overlay: the player is `position: fixed; inset: 0`, owns the whole remote while it is up,
        and the series screen must unmount (so its focus ring cannot answer the same keys).
      */}
      <Route path="/tv/play" element={<TvPlayPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
