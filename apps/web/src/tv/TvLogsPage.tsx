import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { isAppRuntime } from './layout';
import { useTvRefreshHandler } from './pullToRefresh';
import { useTvReady } from './TvShellPage';
import { LogsErrorBoundary } from './logs/LogsErrorBoundary';
import { CopyFallbackDialog } from './logs/CopyFallbackDialog';
import { LogsBody, LogsFilters, LogsHeader } from './logs/LogsPanels';
import { DocIcon, GearIcon } from './logs/LogsIcons';
import { formatLogTotal } from './logs/logsModel';
import { useLogsActions } from './logs/useLogsActions';
import { useLogsFeed } from './logs/useLogsFeed';
import './tvLogs.css';

function webosShellUrl(): string | null {
  const params = new URLSearchParams(location.search);
  return params.get('webosShell');
}

function canChangeServer(): boolean {
  if (isAppRuntime()) return true;
  return webosShellUrl() !== null;
}

function openServerPicker(): void {
  const isTauriLocal = location.protocol === 'tauri:' || location.hostname === 'tauri.localhost';
  if (isTauriLocal) {
    window.location.assign('/index.html?reset=1');
    return;
  }
  const shell = webosShellUrl();
  if (shell) {
    window.location.assign(shell + '?resetServer=1');
    return;
  }
  if (/Android|Windows/i.test(navigator.userAgent)) {
    window.location.assign('http://tauri.localhost/index.html?reset=1');
    return;
  }
  window.location.assign('tauri://localhost/index.html?reset=1');
}

function LogsSidebar(): ReactElement {
  const showServer = canChangeServer();
  return (
    <aside className="tv-logs-sidebar" aria-label="Configurações">
      <div className="tv-logs-sidebar-head">
        <span className="tv-logs-sidebar-icon" aria-hidden="true">
          <GearIcon />
        </span>
        <h2 className="tv-logs-sidebar-title">Configurações</h2>
      </div>
      <nav className="tv-logs-sidebar-nav" aria-label="Seções de configurações">
        <button
          type="button"
          className="tv-logs-sidebar-item"
          aria-current="page"
          data-active="true"
        >
          <span className="tv-logs-sidebar-item-icon" aria-hidden="true">
            <DocIcon />
          </span>
          Logs do Sistema
        </button>
        {showServer ? (
          <button type="button" className="tv-logs-sidebar-item" onClick={openServerPicker}>
            <span className="tv-logs-sidebar-item-icon" aria-hidden="true">
              <GearIcon />
            </span>
            Trocar servidor
          </button>
        ) : null}
      </nav>
    </aside>
  );
}

function LogsScreen(): ReactElement {
  const feed = useLogsFeed();
  const refreshFeed = feed.refresh;
  const refreshScreen = useCallback((): Promise<void> => refreshFeed(), [refreshFeed]);
  useTvRefreshHandler(refreshScreen);
  const actions = useLogsActions(feed.exportFilters);
  const markReady = useTvReady();
  useEffect(() => {
    markReady();
  }, [markReady]);
  const [autoScroll, setAutoScroll] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = listRef.current;
    if (!autoScroll || element === null) return;
    element.scrollTop = element.scrollHeight;
  }, [autoScroll, feed.logs.length]);

  return (
    <section className="tv-logs" aria-labelledby="tv-logs-title">
      <LogsSidebar />
      <div className="tv-logs-main">
        <LogsHeader
          connection={feed.connection}
          uptime={feed.status?.uptime_s ?? null}
          copyBusy={actions.copyBusy}
          exportBusy={actions.exportBusy}
          copyButtonRef={copyButtonRef}
          onCopy={() => void actions.copyLogs()}
          onExport={() => void actions.exportLogs()}
          onClear={feed.clearConsole}
        />
        <LogsFilters
          level={feed.level}
          module={feed.module}
          modules={feed.modules}
          search={feed.search}
          onLevel={feed.setLevel}
          onModule={feed.setModule}
          onSearch={feed.setSearch}
        />
        <LogsBody
          loading={feed.loading}
          error={feed.error}
          logs={feed.logs}
          cleared={feed.cleared}
          onRetry={feed.retry}
          listRef={listRef}
        />
        <footer className="tv-logs-footer">
          <span className="tv-logs-total">
            Total: {formatLogTotal(feed.total)} eventos •{' '}
            {autoScroll ? 'Auto-scroll ativo' : 'Auto-scroll pausado'}
          </span>
          <label className="tv-logs-autoscroll" htmlFor="tv-logs-autoscroll">
            <input
              id="tv-logs-autoscroll"
              type="checkbox"
              checked={autoScroll}
              onChange={(event) => setAutoScroll(event.target.checked)}
            />
            Auto-scroll
          </label>
        </footer>
        <p className="tv-logs-feedback" role="status" aria-live="polite">
          {actions.feedback}
        </p>
      </div>
      {actions.copyFallbackText !== null ? (
        <CopyFallbackDialog
          text={actions.copyFallbackText}
          onClose={() => {
            actions.closeCopyFallback();
            copyButtonRef.current?.focus();
          }}
        />
      ) : null}
    </section>
  );
}

/** `/logs` — contextual, read-only view of the hub logs for `service=anideck` (spec 56/57). */
export function TvLogsPage(): ReactElement {
  return (
    <LogsErrorBoundary>
      <LogsScreen />
    </LogsErrorBoundary>
  );
}
