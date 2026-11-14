import type { ReactElement } from 'react';
import {
  Alert,
  AppHeader,
  Badge,
  Button,
  SegmentedControl,
  Spinner,
  ToastProvider,
} from '@ravileal/ui';
import { BrowserRouter, Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from './api/client';
import type { ConfigDTO } from './api/types';
import { AppRoutes } from './routes';
import { useApi } from './state/useApi';
import { detectTvMode } from './tv/tvMode';

/**
 * The three top-level sections, in the order they sit in the header. The value is the route, so the
 * switcher never keeps a second table of "where am I" next to the one the router already owns.
 */
const SECTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '/', label: 'Biblioteca' },
  { value: '/queue', label: 'Fila' },
  { value: '/scoring', label: 'Regras' },
];

/**
 * Section that owns a location. The top-level screens match exactly; `/queue/…` stays under Fila,
 * and everything else (a series detail, the 404) belongs to the library it was opened from, so the
 * bar always has exactly one selected section instead of none.
 */
function sectionOf(pathname: string): string {
  if (pathname === '/queue' || pathname.startsWith('/queue/')) return '/queue';
  if (pathname === '/scoring') return '/scoring';
  return '/';
}

/** Biblioteca / Fila / Regras, driven by the URL rather than by its own state. */
export function SectionNav(): ReactElement {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const value = sectionOf(pathname);

  return (
    <SegmentedControl
      size="lg"
      ariaLabel="Seções"
      value={value}
      items={SECTIONS.map((section) => ({ value: section.value, label: section.label }))}
      onChange={(next) => {
        // Clicking the section you are already in is a no-op, not a second history entry.
        if (next !== value) navigate(next);
      }}
    />
  );
}

/**
 * Config chips: prove the client wiring against the real `GET /config` contract and give the shell
 * its first honest error state (Alert + working Retry, not a blank corner). The library path and the
 * enabled indexers are the two facts a self-hoster checks first.
 */
export function ConfigBadges({ data }: { data: ConfigDTO }): ReactElement {
  return (
    <div className="app-config">
      <Badge tone="neutral" variant="outline">
        Biblioteca: {data.libraryPath}
      </Badge>
      <Badge tone="info" variant="soft">
        Indexadores: {data.indexers.length > 0 ? data.indexers.join(', ') : 'nenhum'}
      </Badge>
      <Badge tone="neutral" variant="soft">
        v{data.version}
      </Badge>
    </div>
  );
}

/** Placeholder that keeps the meta cluster from collapsing while the first `GET /config` runs. */
export function ConfigLoading(): ReactElement {
  return (
    <div className="app-config-loading">
      <Spinner size={16} label="Carregando configuração" />
    </div>
  );
}

/**
 * The shell: one sticky `AppHeader` carrying the brand, the section switcher and the config chips,
 * then the screen below it.
 *
 * The config fetch lives here rather than inside the chips because a failure belongs in the content
 * column: the meta slot is hidden below 900px, and an error nobody can see is worse than no error.
 * `ToastProvider` sits above the router so every screen (and the later grab/import feedback) shares
 * one toast stack; `BrowserRouter` owns the URL and the api serves the SPA fallback in production,
 * so deep links work without a server rewrite.
 *
 * TV mode (T37) is a class on this same container, never a second shell: the `/tv` route, `?tv=1`
 * or a webOS user agent flips `tv-mode` on, and the TV stylesheet drops the mouse-only chrome from
 * *every* screen. The location is read through the router, so the mode follows the URL both ways:
 * walking from `/tv` into `/tv/series/:id` stays on the 10-foot layout without re-adding the flag,
 * and the desktop routes keep their header even when `?tv=1` is absent.
 *
 * The bar itself is **not rendered** in TV mode (F5/S3: «tirar a barra de título do anime tracker»).
 * A 10-foot screen is one page wide and the title is worth 100px of the first card; the TV home
 * carries its own minimal search bar instead, and the series screen its own banner. Rendering
 * nothing — rather than hiding it with CSS — keeps the brand link out of the tab order and the
 * config fetch's spinner out of the layout.
 */
function Shell(): ReactElement {
  const config = useApi((signal) => api.config({ signal }));
  const { pathname, search } = useLocation();
  const tvMode = detectTvMode({ pathname, search, userAgent: navigator.userAgent });

  return (
    <div
      className={tvMode ? 'app-shell tv-mode' : 'app-shell'}
      data-tv-mode={tvMode ? 'true' : 'false'}
    >
      {tvMode ? null : (
        <AppHeader
          brand={<Link to="/">anime-tracker</Link>}
          nav={<SectionNav />}
          meta={
            config.data !== null ? (
              <ConfigBadges data={config.data} />
            ) : config.error === null ? (
              <ConfigLoading />
            ) : undefined
          }
        />
      )}
      <main className="app-main">
        {config.error !== null ? (
          <Alert
            tone="danger"
            title="Não foi possível carregar a configuração"
            action={
              <Button variant="secondary" size="sm" onClick={config.reload}>
                Tentar novamente
              </Button>
            }
          >
            {config.error.message}
          </Alert>
        ) : null}
        <AppRoutes />
      </main>
    </div>
  );
}

export function App(): ReactElement {
  return (
    <ToastProvider>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </ToastProvider>
  );
}
