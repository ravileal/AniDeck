import { request, withQuery } from './client';
import type { RequestOptions } from './client';
import type { LogsFiltersDTO, LogsPageDTO, LogsStatusDTO } from './types';

/**
 * The web client of the AniDeck logs proxy. Everything is read-only: the browser never talks to the
 * hub (no hub URL/token here), only to the same-origin `/api/v1/logs*` routes that force
 * `service=anideck`.
 */

export const LOGS_LIST_URL = '/api/v1/logs';
export const LOGS_EXPORT_URL = '/api/v1/logs/export';
export const LOGS_STATUS_URL = '/api/v1/logs/status';
export const LOGS_STREAM_URL = '/api/v1/logs/stream';

export type LogsQueryValue = string | number | boolean | undefined | null;

/** Only defined filter values cross; `service` is never sent by the browser. */
export const logsQuery = (
  filters: LogsFiltersDTO = {},
  extra: Readonly<Record<string, LogsQueryValue>> = {},
): Record<string, LogsQueryValue> => ({
  level: filters.level,
  module: filters.module,
  q: filters.q,
  limit: filters.limit,
  cursor: filters.cursor,
  order: filters.order,
  since: filters.since,
  until: filters.until,
  trace_id: filters.trace_id,
  container: filters.container,
  ...extra,
});

export const logsPath = (path: string, filters: LogsFiltersDTO = {}): string =>
  withQuery(path, logsQuery(filters));

export function fetchLogs(
  filters: LogsFiltersDTO = {},
  options: RequestOptions = {},
): Promise<LogsPageDTO> {
  return request<LogsPageDTO>(logsPath(LOGS_LIST_URL, filters), options);
}

export function fetchLogsStatus(options: RequestOptions = {}): Promise<LogsStatusDTO> {
  return request<LogsStatusDTO>(LOGS_STATUS_URL, options);
}

/** Activation of "Copiar Logs" / "Exportar arquivo .log": always the API export, never the DOM. */
export function fetchLogsExport(
  filters: LogsFiltersDTO = {},
  options: RequestOptions = {},
): Promise<string> {
  const headers = new Headers(options.headers);
  headers.set('accept', 'text/plain; charset=utf-8');
  return request<string>(logsPath(LOGS_EXPORT_URL, filters), { ...options, headers });
}
