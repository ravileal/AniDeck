import type { ReactElement, RefObject } from 'react';
import type { LogRecordDTO } from '../../api/types';
import {
  formatUptime,
  logLevelLabel,
  logsErrorMessage,
  formatLogTime,
  displayModule,
} from './logsModel';
import type { LogsConnection } from './useLogsFeed';
import { ChevronDownIcon, CopyIcon, DownloadIcon, SearchIcon, TrashIcon } from './LogsIcons';

const LEVEL_TABS = [
  { label: 'Todos', value: '' },
  { label: 'INFO', value: 'info' },
  { label: 'WARN', value: 'warn' },
  { label: 'ERROR', value: 'error' },
  { label: 'DEBUG', value: 'debug' },
] as const;

export const connectionLabel = (connection: LogsConnection): string => {
  if (connection === 'live') return 'Em tempo real • Ativo';
  if (connection === 'reconnecting') return 'Reconectando…';
  if (connection === 'offline') return 'Offline';
  return 'Conectando…';
};

export function LogsHeader({
  connection,
  uptime,
  copyBusy,
  exportBusy,
  onCopy,
  onExport,
  onClear,
  copyButtonRef,
}: {
  connection: LogsConnection;
  uptime: number | null | undefined;
  copyBusy: boolean;
  exportBusy: boolean;
  copyButtonRef: RefObject<HTMLButtonElement>;
  onCopy: () => void;
  onExport: () => void;
  onClear: () => void;
}): ReactElement {
  return (
    <header className="tv-logs-header">
      <div className="tv-logs-heading">
        <div className="tv-logs-title-row">
          <h1 className="tv-logs-title" id="tv-logs-title">
            Logs do Sistema
          </h1>
          <span className="tv-logs-pill" data-state={connection} role="status">
            <span className="tv-logs-pill-dot" aria-hidden="true" />
            {connectionLabel(connection)}
          </span>
        </div>
        <span className="tv-logs-uptime">Uptime {formatUptime(uptime)}</span>
      </div>
      <div className="tv-logs-actions">
        <button
          type="button"
          className="tv-logs-action"
          aria-busy={copyBusy}
          data-busy={copyBusy ? 'true' : 'false'}
          onClick={onCopy}
          ref={copyButtonRef}
        >
          <span className="tv-logs-action-icon" aria-hidden="true">
            <CopyIcon />
          </span>
          Copiar Logs
        </button>
        <button
          type="button"
          className="tv-logs-action"
          aria-busy={exportBusy}
          data-busy={exportBusy ? 'true' : 'false'}
          onClick={onExport}
        >
          <span className="tv-logs-action-icon" aria-hidden="true">
            <DownloadIcon />
          </span>
          Exportar arquivo .log
        </button>
        <button type="button" className="tv-logs-action tv-logs-action--quiet" onClick={onClear}>
          <span className="tv-logs-action-icon" aria-hidden="true">
            <TrashIcon />
          </span>
          Limpar console
        </button>
      </div>
    </header>
  );
}

export function LogsFilters({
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
        <span className="tv-logs-sr-only">Módulo</span>
        <span className="tv-logs-select-wrap">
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
          <span className="tv-logs-select-chevron" aria-hidden="true">
            <ChevronDownIcon />
          </span>
        </span>
      </label>
      <label className="tv-logs-field tv-logs-field--search" htmlFor="tv-logs-search">
        <span className="tv-logs-sr-only">Buscar</span>
        <span className="tv-logs-search-wrap">
          <span className="tv-logs-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            id="tv-logs-search"
            className="tv-logs-search"
            type="search"
            placeholder="Buscar nos logs..."
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
        </span>
      </label>
    </div>
  );
}

function LogsLine({ record }: { record: LogRecordDTO }): ReactElement {
  const level = logLevelLabel(record);
  return (
    <div className={`tv-logs-line tv-logs-line--${level.toLowerCase()}`} data-level={level}>
      <span className="tv-logs-line-text">
        <span className="tv-logs-line-prefix">
          [{formatLogTime(record.ts)}] [{displayModule(record.module)}]
        </span>{' '}
        <span className="tv-logs-line-level">{level}</span>{' '}
        <span className="tv-logs-line-message">{record.message}</span>
      </span>
    </div>
  );
}

export function LogsBody({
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
