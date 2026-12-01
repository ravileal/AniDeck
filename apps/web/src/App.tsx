import type { ReactElement } from 'react';
import { Alert, Badge, Button, Spinner, ToastProvider } from '@ravileal/ui';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { api } from './api/client';
import type { ConfigResponseDTO } from './api/types';
import { AppSidebar } from './pages/components/AppSidebar';
import { AppRoutes } from './routes';
import { useApi } from './state/useApi';
import { detectTvMode } from './tv/tvMode';

/**
 * Config chips: prove the client wiring against the real `GET /config` contract and give the shell
 * its first honest error state (Alert + working Retry, not a blank corner). The library path and the
 * enabled indexers are the two facts a self-hoster checks first.
 */
export function ConfigBadges({ data }: { data: ConfigResponseDTO }): ReactElement {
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
 * The shell (task T7.1, reshelled by T48): the **sidebar** on the left and the screen on the right.
 *
 * T48 replaces the sticky `AppHeader` with `AppSidebar`: the brand, the section switcher and the
 * anime search all moved into one collapsible rail, Biblioteca (`/`) is the home screen, and the
 * content column is plain flow — no top bar follows the scroll. The rail is the only sticky box, so
 * a series page scrolls to its last episode without the search bar sitting on top of it.
 *
 * The config fetch lives here rather than inside the chips because a failure belongs in the content
 * column: a rail that is collapsed hides its footer, and an error nobody can see is worse than no
 * error. `ToastProvider` sits above the router so every screen (and the grab/import feedback) shares
 * one toast stack; `BrowserRouter` owns the URL and the api serves the SPA fallback in production,
 * so deep links work without a server rewrite.
 *
 * TV mode (T37) is a class on this same container, never a second shell: the `/tv` route, `?tv=1`
 * or a webOS user agent flips `tv-mode` on, and the TV stylesheet drops the mouse-only chrome from
 * *every* screen. A 10-foot screen is one page wide, so the shell renders **no sidebar** there (the
 * TV screens carry their own minimal search and banners) and the content keeps the full viewport.
 */
function Shell(): ReactElement {
  const config = useApi((signal) => api.config({ signal }));
  const { pathname, search } = useLocation();
  const tvMode = detectTvMode({ pathname, search, userAgent: navigator.userAgent });

  return (
    <div
      className={tvMode ? 'app-shell tv-mode' : 'app-shell'}
      data-tv-mode={tvMode ? 'true' : 'false'}
      style={tvMode ? undefined : { flexDirection: 'row', alignItems: 'flex-start' }}
    >
      {tvMode ? null : (
        <AppSidebar
          footer={
            config.data !== null ? (
              <ConfigBadges data={config.data} />
            ) : config.error === null ? (
              <ConfigLoading />
            ) : null
          }
        />
      )}
      <main className="app-main" style={tvMode ? undefined : { flex: '1 1 auto', minWidth: 0 }}>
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
