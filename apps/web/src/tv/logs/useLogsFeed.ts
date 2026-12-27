import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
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
  /** Applied filters (debounced search) for list/stream. */
  filters: LogsFiltersDTO;
  /** Same filters + `order=asc`, shared by copy/export so they match the rendered list. */
  exportFilters: LogsFiltersDTO;
  logs: LogRecordDTO[];
  total: number;
  modules: string[];
  loading: boolean;
  error: Error | null;
  status: LogsStatusDTO | null;
  connection: LogsConnection;
  cleared: boolean;
  retry: () => void;
  /** Re-reads the feed with the current filters and resolves when that read settles. */
  refresh: () => Promise<void>;
  clearConsole: () => void;
}

const lastIdOf = (logs: readonly LogRecordDTO[]): number | null => {
  let last: number | null = null;
  for (const entry of logs) if (last === null || entry.id > last) last = entry.id;
  return last;
};

interface FeedState {
  logs: LogRecordDTO[];
  total: number;
  cleared: boolean;
}

type FeedAction =
  | { type: 'reset' }
  | { type: 'page'; logs: LogRecordDTO[]; total: number }
  | { type: 'append'; record: LogRecordDTO }
  | { type: 'clear' };

const INITIAL_FEED: FeedState = { logs: [], total: 0, cleared: false };

/** One owner for logs + total: a duplicate id is discarded and never inflates the total. */
export const logsFeedReducer = (state: FeedState, action: FeedAction): FeedState => {
  switch (action.type) {
    case 'reset':
      return INITIAL_FEED;
    case 'page':
      return { logs: action.logs, total: action.total, cleared: false };
    case 'clear':
      return state.logs.length === 0 && state.cleared
        ? state
        : { ...state, logs: [], cleared: true };
    case 'append': {
      const duplicate =
        action.record.id !== 0 && state.logs.some((entry) => entry.id === action.record.id);
      if (duplicate) return state;
      return {
        logs: [...state.logs, action.record],
        total: state.total + 1,
        cleared: false,
      };
    }
  }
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
  const [feed, dispatch] = useReducer(logsFeedReducer, INITIAL_FEED);
  const [modules, setModules] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [status, setStatus] = useState<LogsStatusDTO | null>(null);
  const [connection, setConnection] = useState<LogsConnection>('connecting');
  const statusRef = useRef<LogsStatusDTO | null>(null);
  const waiters = useRef<Array<() => void>>([]);

  const settle = useCallback((): void => {
    const pending = waiters.current;
    waiters.current = [];
    for (const resolve of pending) resolve();
  }, []);

  useEffect(() => () => settle(), [settle]);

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
  const exportFilters = useMemo<LogsFiltersDTO>(() => ({ ...filters, order: 'asc' }), [filters]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let closeStream: (() => void) | null = null;
    setLoading(true);
    setError(null);
    dispatch({ type: 'reset' });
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

    void fetchLogs(exportFilters, { signal: controller.signal }).then(
      (raw) => {
        if (!active) return;
        const page = normalizeLogsPage(raw);
        dispatch({ type: 'page', logs: page.logs, total: page.total });
        setModules(page.modules);
        setLoading(false);
        settle();
        closeStream = openLogsStream(filters, lastIdOf(page.logs), {
          onReady: () => {
            if (active) setConnection('live');
          },
          onLog: (record) => {
            if (!active) return;
            dispatch({ type: 'append', record });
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
        settle();
      },
    );

    return () => {
      active = false;
      controller.abort();
      closeStream?.();
    };
  }, [exportFilters, filters, retryToken, settle]);

  const retry = useCallback((): void => setRetryToken((current) => current + 1), []);
  const refresh = useCallback((): Promise<void> => {
    const answer = new Promise<void>((resolve) => {
      waiters.current.push(resolve);
    });
    setRetryToken((current) => current + 1);
    return answer;
  }, []);
  const clearConsole = useCallback((): void => {
    dispatch({ type: 'clear' });
  }, []);

  return {
    level,
    setLevel,
    module,
    setModule,
    search,
    setSearch,
    filters,
    exportFilters,
    logs: feed.logs,
    total: feed.total,
    modules,
    loading,
    error,
    status,
    connection,
    cleared: feed.cleared,
    retry,
    refresh,
    clearConsole,
  };
}
