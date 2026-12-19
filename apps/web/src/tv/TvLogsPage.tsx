import { useEffect, useRef, useState } from 'react';
import type { ReactElement, RefObject } from 'react';
import type { LogRecordDTO } from '../api/types';
import { useTvReady } from './TvShellPage';
import { LogsErrorBoundary } from './logs/LogsErrorBoundary';
import {
  formatLogLine,
  formatLogTotal,
  formatUptime,
  logLevelLabel,
  logsErrorMessage,
} from './logs/logsModel';
import { useLogsActions } from './logs/useLogsActions';
import { useLogsFeed } from './logs/useLogsFeed';
import type { LogsConnection } from './logs/useLogsFeed';
import './tvLogs.css';

const LEVEL_TABS = [
  { label: 'Todos', value: '' },
  { label: 'INFO', value: 'info' },
  { label: 'WARN', value: 'warn' },
  { label: 'ERROR', value: 'error' },
  { label: 'DEBUG', value: 'debug' },
] as const;

const connectionLabel = (connection: LogsConnection): string => {
  if (connection === 'live') return 'Em tempo real • Ativo';
  if (connection === 'reconnecting') return 'Reconectando…';
  if (connection === 'offline') return 'Offline';
  return 'Conectando…';
};

function LogsHeader({
  connection,
  uptime,
  copyBusy,
  exportBusy,
  onCopy,
  onExport,
  onClear,
}: {
  connection: LogsConnection;
  uptime: number | null | undefined;
  copyBusy: boolean;
  exportBusy: boolean;
  onCopy: () => void;
  onExport: () => void;
  onClear: () => void;
}): ReactElement {
  return (
    <header className="tv-logs-header">
      <div className="tv-logs-heading">
        <h1 className="tv-logs-title" id="tv-logs-title">
          Logs do Sistema
        </h1>
        <div className="tv-logs-meta">
          <span className="tv-logs-pill" data-state={connection} role="status">
            <span className="tv-logs-pill-dot" aria-hidden="true" />
            {connectionLabel(connection)}
          </span>
          <span className="tv-logs-uptime">Uptime {formatUptime(uptime)}</span>
        </div>
      </div>
      <div className="tv-logs-actions">
        <button
          type="button"
          className="tv-logs-action"
          aria-busy={copyBusy}
          data-busy={copyBusy ? 'true' : 'false'}
          onClick={onCopy}
        >
          Copiar Logs
        </button>
        <button
          type="button"
          className="tv-logs-action"
          aria-busy={exportBusy}
          data-busy={exportBusy ? 'true' : 'false'}
          onClick={onExport}
        >
          Exportar arquivo .log
        </button>
        <button type="button" className="tv-logs-action tv-logs-action--quiet" onClick={onClear}>
          Limpar console
        </button>
      </div>
    </header>
  );
}

function LogsFilters({
  level,
  module,
  modules,
  search,
  onLevel,
  onModule,
  onSearch,
}: {
  level: string;
  module: string;
  modules: readonly string[];
  search: string;
  onLevel: (value: string) => void;
  onModule: (value: string) => void;
  onSearch: (value: string) => void;
}): ReactElement {
  return (
    <div className="tv-logs-filters">
      <div className="tv-logs-tabs" role="group" aria-label="Filtrar por nível">
        {LEVEL_TABS.map((tab) => (
          <button
            key={tab.label}
            type="button"
            className="tv-logs-tab"
            aria-pressed={level === tab.value}
            data-active={level === tab.value ? 'true' : 'false'}
            onClick={() => onLevel(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <label className="tv-logs-field tv-logs-field--module" htmlFor="tv-logs-module">
        <span className="tv-logs-field-label">Módulo</span>
        <select
          id="tv-logs-module"
          className="tv-logs-select"
          value={module}
          onChange={(event) => onModule(event.target.value)}
        >
          <option value="">Todos os módulos</option>
          {modules.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="tv-logs-field tv-logs-field--search" htmlFor="tv-logs-search">
        <span className="tv-logs-field-label">Buscar</span>
        <input
          id="tv-logs-search"
          className="tv-logs-search"
          type="search"
          placeholder="Buscar nos logs..."
          value={search}
          onChange={(event) => onSearch(event.target.value)}
        />
      </label>
    </div>
  );
}

function LogsLine({ record }: { record: LogRecordDTO }): ReactElement {
  const level = logLevelLabel(record);
  return (
    <div className={`tv-logs-line tv-logs-line--${level.toLowerCase()}`} data-level={level}>
      <span className="tv-logs-line-text">{formatLogLine(record)}</span>
    </div>
  );
}

function LogsBody({
  loading,
  error,
  logs,
  cleared,
  onRetry,
  listRef,
}: {
  loading: boolean;
  error: Error | null;
  logs: readonly LogRecordDTO[];
  cleared: boolean;
  onRetry: () => void;
  listRef: RefObject<HTMLDivElement>;
}): ReactElement {
  return (
    <div className="tv-logs-panel">
      {error !== null ? (
        <div className="tv-logs-error" role="alert">
          <p className="tv-logs-error-text">{logsErrorMessage(error)}</p>
          <button type="button" className="tv-logs-action" onClick={onRetry}>
            Tentar novamente
          </button>
        </div>
      ) : null}
      {loading ? (
        <p className="tv-logs-loading" role="status">
          Carregando logs…
        </p>
      ) : null}
      {!loading && error === null && logs.length === 0 ? (
        <p className="tv-logs-empty">
          {cleared ? 'Console limpo — aguardando novos logs.' : 'Nenhum log encontrado.'}
        </p>
      ) : null}
      <div
        className="tv-logs-list"
        role="log"
        aria-live="polite"
        aria-label="Linhas de log"
        tabIndex={0}
        ref={listRef}
      >
        {logs.map((record, index) => (
          <LogsLine key={`${record.id}-${index}`} record={record} />
        ))}
      </div>
    </div>
  );
}

function LogsScreen(): ReactElement {
  const feed = useLogsFeed();
  const actions = useLogsActions(feed.exportFilters);
  const markReady = useTvReady();
  useEffect(() => {
    markReady();
  }, [markReady]);
  const [autoScroll, setAutoScroll] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = listRef.current;
    if (!autoScroll || element === null) return;
    element.scrollTop = element.scrollHeight;
  }, [autoScroll, feed.logs.length]);

  return (
    <section className="tv-logs" aria-labelledby="tv-logs-title">
      <aside className="tv-logs-sidebar" aria-label="Configurações">
        <p className="tv-logs-sidebar-title">Configurações</p>
        <nav className="tv-logs-sidebar-nav" aria-label="Seções de configurações">
          <button
            type="button"
            className="tv-logs-sidebar-item"
            aria-current="page"
            data-active="true"
          >
            <span className="tv-logs-sidebar-dot" aria-hidden="true" />
            Logs do Sistema
          </button>
        </nav>
      </aside>
      <div className="tv-logs-main">
        <LogsHeader
          connection={feed.connection}
          uptime={feed.status?.uptime_s ?? null}
          copyBusy={actions.copyBusy}
          exportBusy={actions.exportBusy}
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
    </section>
  );
}

/** `/logs` — contextual, read-only view of the hub logs for `service=anideck` (spec 56). */
export function TvLogsPage(): ReactElement {
  return (
    <LogsErrorBoundary>
      <LogsScreen />
    </LogsErrorBoundary>
  );
}
