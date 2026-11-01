import type { ReactElement } from 'react';
import { Alert, Badge, Button, PageHeader, Spinner, ToastProvider } from '@ravileal/ui';
import { BrowserRouter, NavLink } from 'react-router-dom';
import { api } from './api/client';
import { AppRoutes } from './routes';
import { useApi } from './state/useApi';

/**
 * Config badge: proves the client wiring against the real `GET /config` contract and gives the
 * shell its first honest error state (Alert + working Retry, not a blank corner). The library path
 * and the enabled indexers are the two facts a self-hoster checks first.
 */
export function ConfigBadge(): ReactElement {
  const { data, error, loading, reload } = useApi((signal) => api.config({ signal }));

  if (loading) {
    return (
      <div className="app-config-loading">
        <Spinner size={16} label="Carregando configuração" />
      </div>
    );
  }

  if (error !== null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar a configuração"
        action={
          <Button variant="secondary" size="sm" onClick={reload}>
            Tentar novamente
          </Button>
        }
      >
        {error.message}
      </Alert>
    );
  }

  if (data === null) return <></>;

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

const navLinkClass = ({ isActive }: { isActive: boolean }): string =>
  isActive ? 'app-nav-link app-nav-link--active' : 'app-nav-link';

/**
 * Application shell. `ToastProvider` sits at the root so every screen (and the later grab/import
 * feedback) shares one toast stack; `BrowserRouter` owns the URL and the api serves the SPA fallback
 * in production, so deep links work without a server rewrite.
 */
export function App(): ReactElement {
  return (
    <ToastProvider>
      <BrowserRouter>
        <div className="app-shell">
          <PageHeader
            title="anime-tracker"
            subtitle="Biblioteca, lançamentos e fila de downloads"
            actions={
              <nav className="app-nav" aria-label="Navegação principal">
                <NavLink to="/" end className={navLinkClass}>
                  Biblioteca
                </NavLink>
                <NavLink to="/queue" className={navLinkClass}>
                  Fila
                </NavLink>
                <NavLink to="/scoring" end className={navLinkClass}>
                  Regras
                </NavLink>
              </nav>
            }
          />
          <ConfigBadge />
          <main className="app-main">
            <AppRoutes />
          </main>
        </div>
      </BrowserRouter>
    </ToastProvider>
  );
}
