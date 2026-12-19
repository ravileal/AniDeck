import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchLogs, fetchLogsStatus } from '../../api/logs';
import { openLogsStream } from '../../api/logsStream';
import type { LogRecordDTO, LogsFiltersDTO, LogsStatusDTO } from '../../api/types';
import { normalizeLogsPage, normalizeLogsStatus } from './logsModel';

/** Short debounce for the search field: one request per settled term (spec 56). */
export const LOGS_SEARCH_DEBOUNCE_MS = 260;

export type LogsConnection = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface LogsFeed {
  level: string;
  setLevel: (value: string) => void;
  module: string;
  setModule: (value: string) => void;
  search: string;
  setSearch: (value: string) => void;
  /** Applied filters (debounced search); shared by list, copy, export and stream. */
  filters: LogsFiltersDTO;
  logs: LogRecordDTO[];
  total: number;
  modules: string[];
  loading: boolean;
  error: Error | null;
  status: LogsStatusDTO | null;
  connection: LogsConnection;
  cleared: boolean;
  retry: () => void;
  clearConsole: () => void;
}

const lastIdOf = (logs: readonly LogRecordDTO[]): number | null => {
  let last: number | null = null;
  for (const entry of logs) if (last === null || entry.id > last) last = entry.id;
  return last;
};

/**
 * Owns the `/logs` data lifecycle: debounced filters, initial list + status read, the SSE tail and
 * the local-only clear. Every filter change aborts the previous read/stream (stale answers ignored)
 * and starts from a fresh page.
 */
export function useLogsFeed(): LogsFeed {
  const [level, setLevel] = useState('');
  const [module, setModule] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [retryToken, setRetryToken] = useState(0);
  const [logs, setLogs] = useState<LogRecordDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [modules, setModules] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [status, setStatus] = useState<LogsStatusDTO | null>(null);
  const [connection, setConnection] = useState<LogsConnection>('connecting');
  const [cleared, setCleared] = useState(false);
  const statusRef = useRef<LogsStatusDTO | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), LOGS_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const filters = useMemo<LogsFiltersDTO>(
    () => ({
      level: level === '' ? undefined : level,
      module: module === '' ? undefined : module,
      q: query === '' ? undefined : query,
    }),
    [level, module, query],
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let closeStream: (() => void) | null = null;
    setLoading(true);
    setError(null);
    setLogs([]);
    setTotal(0);
    setCleared(false);
    setConnection('connecting');

    void fetchLogsStatus({ signal: controller.signal }).then(
      (raw) => {
        if (!active) return;
        const next = normalizeLogsStatus(raw);
        statusRef.current = next;
        setStatus(next);
        if (!next.live) setConnection((current) => (current === 'live' ? current : 'offline'));
      },
      () => {
        if (!active) return;
        const offline = normalizeLogsStatus(null);
        statusRef.current = offline;
        setStatus(offline);
        setConnection((current) => (current === 'live' ? current : 'offline'));
      },
    );

    void fetchLogs({ ...filters, order: 'asc' }, { signal: controller.signal }).then(
      (raw) => {
        if (!active) return;
        const page = normalizeLogsPage(raw);
        setLogs(page.logs);
        setTotal(page.total);
        setModules(page.modules);
        setLoading(false);
        closeStream = openLogsStream(filters, lastIdOf(page.logs), {
          onReady: () => {
            if (active) setConnection('live');
          },
          onLog: (record) => {
            if (!active) return;
            setLogs((current) => {
              const duplicate = record.id !== 0 && current.some((entry) => entry.id === record.id);
              return duplicate ? current : [...current, record];
            });
            setTotal((current) => current + 1);
            setCleared(false);
          },
          onServerError: () => {
            if (!active) return;
            setConnection(statusRef.current?.live === false ? 'offline' : 'reconnecting');
          },
          onTransportError: () => {
            if (!active) return;
            setConnection(statusRef.current?.live === false ? 'offline' : 'reconnecting');
          },
        });
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(reason instanceof Error ? reason : new Error(String(reason)));
        setLoading(false);
        setConnection('offline');
      },
    );

    return () => {
      active = false;
      controller.abort();
      closeStream?.();
    };
  }, [filters, retryToken]);

  const retry = useCallback((): void => setRetryToken((current) => current + 1), []);
  const clearConsole = useCallback((): void => {
    setLogs([]);
    setCleared(true);
  }, []);

  return {
    level,
    setLevel,
    module,
    setModule,
    search,
    setSearch,
    filters,
    logs,
    total,
    modules,
    loading,
    error,
    status,
    connection,
    cleared,
    retry,
    clearConsole,
  };
}
