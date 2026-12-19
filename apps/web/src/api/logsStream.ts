import { LOGS_STREAM_URL, logsPath } from './logs';
import type { LogsFiltersDTO } from './types';
import type { LogRecordDTO } from './types';
import { normalizeLogRecord } from '../tv/logs/logsModel';

/**
 * Thin EventSource wrapper for `GET /api/v1/logs/stream` (spec 56).
 *
 * Frames are optional data: malformed payloads are dropped, never thrown. A server-sent `error`
 * frame or a transport failure closes the current source and reports reconnecting; this wrapper
 * owns the reconnect timer and reopens with the updated cursor as `after` (unlike EventSource's
 * built-in retry, which would reuse the initial URL).
 */

export interface LogsStreamHandlers {
  onReady?: (cursor: number | null) => void;
  onLog?: (record: LogRecordDTO) => void;
  /** Server-sent `event: error` after the stream opened. */
  onServerError?: () => void;
  /** Transport failure: the wrapper schedules its own reconnect. */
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

export const LOGS_STREAM_RECONNECT_MS = 1000;

const parseCursor = (value: number | string | null | undefined): number | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
};

/**
 * Opens the SSE stream; returns the idempotent close. Without EventSource (SSR/jsdom) it reports a
 * transport failure instead of throwing during render.
 *
 * Reconnect is owned here, not by EventSource's built-in retry: the built-in retry reuses the URL
 * with the initial `after`, replaying old rows. This wrapper closes the failed source and opens a
 * new one with `after` updated to the highest received id (or the `ready` cursor when no initial
 * cursor existed), so a reconnect resumes from the last row without replay/inflating the total.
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

  let cursor = parseCursor(after);
  let closed = false;
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const closeSource = (): void => {
    if (source === null) return;
    source.close();
    source = null;
  };

  const scheduleReconnect = (): void => {
    if (closed || timer !== null) return;
    closeSource();
    timer = setTimeout(() => {
      timer = null;
      if (!closed) connect();
    }, LOGS_STREAM_RECONNECT_MS);
  };

  const connect = (): void => {
    if (closed) return;
    const current = new EventSource(logsStreamUrl(filters, cursor));
    source = current;
    const isCurrent = (): boolean => !closed && source === current;

    current.addEventListener('ready', (event: Event) => {
      if (!isCurrent()) return;
      const readyCursor = safeCursor((event as MessageEvent<unknown>).data as string | undefined);
      if (cursor === null && readyCursor !== null) cursor = readyCursor;
      handlers.onReady?.(readyCursor);
    });

    current.addEventListener('log', (event: Event) => {
      if (!isCurrent()) return;
      const data = (event as MessageEvent<unknown>).data;
      if (typeof data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data) as unknown;
      } catch {
        return;
      }
      const record = normalizeLogRecord(parsed);
      if (record === null) return;
      if (record.id > 0 && (cursor === null || record.id > cursor)) cursor = record.id;
      handlers.onLog?.(record);
    });

    current.addEventListener('error', (event: Event) => {
      if (!isCurrent()) return;
      const data = (event as MessageEvent<unknown>).data;
      if (typeof data === 'string') handlers.onServerError?.();
      else handlers.onTransportError?.();
      scheduleReconnect();
    });
  };

  connect();

  return () => {
    if (closed) return;
    closed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    closeSource();
  };
};
