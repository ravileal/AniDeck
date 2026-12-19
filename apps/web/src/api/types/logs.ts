/** Consumer mirror of the hub logs proxy contract (docs/contracts.md, spec 56). */

export interface LogRecordDTO {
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

export interface LogsPageDTO {
  logs: LogRecordDTO[];
  next_cursor: string | null;
  total: number;
  order: string;
  modules: string[];
}

export interface LogsStatusDTO {
  live: boolean;
  uptime_s: number | null;
  version: string | null;
  checked_at: string;
}

/** Filters accepted by `GET /api/v1/logs`, `/logs/export` and `/logs/stream`. */
export interface LogsFiltersDTO {
  level?: string;
  module?: string;
  q?: string;
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
  since?: string;
  until?: string;
  trace_id?: string;
  container?: string;
}
