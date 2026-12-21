/**
 * Wire shapes of the hub logs API, scoped to `service=anideck` (spec 56 / nervature spec 43).
 *
 * The names deliberately avoid the `Dto` suffix: this proxy mirrors the hub payload verbatim and the
 * web declares its own consumer view, so there is no separate api-side DTO mapping to drift.
 */

export interface LogRecord {
  id: number;
  ts: string;
  received_at: string;
  service: string;
  module: string;
  level: string;
  message: string;
  trace_id: string | null;
  container: string | null;
  attrs: Record<string, unknown>;
}

export interface LogsPage {
  logs: LogRecord[];
  next_cursor: string | null;
  total: number;
  order: string;
  modules: string[];
}

export interface LogsStatus {
  live: boolean;
  uptime_s: number | null;
  version: string | null;
  checked_at: string;
}
