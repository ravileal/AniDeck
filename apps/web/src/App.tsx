import type { ReactElement } from 'react';
import { Alert, Badge, Button, Spinner, ToastProvider } from '@ravileal/ui';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { api } from './api/client';
import type { ConfigResponseDTO } from './api/types';
import { AppRoutes } from './routes';
import { useApi } from './state/useApi';
import { TvSplash } from './tv/TvSplash';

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
 * The TV-only shell (task T55): no sidebar, no desktop layout.
 * The `tv-mode` class is always present. The splash is the first node.
 */
function Shell(): ReactElement {
  const config = useApi((signal) => api.config({ signal }));
  const { pathname, search } = useLocation();

  return (
    <div className="app-shell tv-mode" data-tv-mode="true">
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
        {/* Splash is rendered by TvShellPage, but we keep the export for tests */}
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
