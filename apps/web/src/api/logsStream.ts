import { LOGS_STREAM_URL, logsPath } from './logs';
import type { LogsFiltersDTO } from './types';
import type { LogRecordDTO } from './types';
import { normalizeLogRecord } from '../tv/logs/logsModel';

/**
 * Thin EventSource wrapper for `GET /api/v1/logs/stream` (spec 56).
 *
 * Frames are optional data: malformed payloads are dropped, never thrown. A server-sent `error`
 * frame and a transport failure both leave the stream in reconnecting state; `EventSource` itself
 * owns the retry cadence.
 */

export interface LogsStreamHandlers {
  onReady?: (cursor: number | null) => void;
  onLog?: (record: LogRecordDTO) => void;
  /** Server-sent `event: error` after the stream opened. */
  onServerError?: () => void;
  /** Transport failure: the EventSource will retry on its own. */
  onTransportError?: () => void;
}

/** Builds the same-origin stream URL with the optional resume cursor. */
export const logsStreamUrl = (
  filters: LogsFiltersDTO,
  after: number | string | null | undefined,
): string => {
  const base = logsPath(LOGS_STREAM_URL, filters);
  if (after === null || after === undefined || after === '') return base;
  return `${base}${base.includes('?') ? '&' : '?'}after=${encodeURIComponent(String(after))}`;
};

const safeCursor = (data: string | undefined): number | null => {
  if (data === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const cursor = (parsed as Record<string, unknown>)['cursor'];
    return typeof cursor === 'number' && Number.isFinite(cursor) ? cursor : null;
  } catch {
    return null;
  }
};

/**
 * Opens the SSE stream; returns the idempotent close. Without EventSource (SSR/jsdom) it reports a
 * transport failure instead of throwing during render.
 */
export const openLogsStream = (
  filters: LogsFiltersDTO,
  after: number | string | null | undefined,
  handlers: LogsStreamHandlers,
): (() => void) => {
  if (typeof EventSource === 'undefined') {
    handlers.onTransportError?.();
    return () => undefined;
  }

  const source = new EventSource(logsStreamUrl(filters, after));
  let closed = false;

  source.addEventListener('ready', (event: Event) => {
    if (closed) return;
    handlers.onReady?.(safeCursor((event as MessageEvent<unknown>).data as string | undefined));
  });

  source.addEventListener('log', (event: Event) => {
    if (closed) return;
    const data = (event as MessageEvent<unknown>).data;
    if (typeof data !== 'string') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data) as unknown;
    } catch {
      return;
    }
    const record = normalizeLogRecord(parsed);
    if (record !== null) handlers.onLog?.(record);
  });

  source.addEventListener('error', (event: Event) => {
    if (closed) return;
    const data = (event as MessageEvent<unknown>).data;
    if (typeof data === 'string') handlers.onServerError?.();
    else handlers.onTransportError?.();
  });

  return () => {
    if (closed) return;
    closed = true;
    source.close();
  };
};
