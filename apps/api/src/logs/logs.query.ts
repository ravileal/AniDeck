/**
 * Query plumbing for the logs proxy: only the documented filter keys cross to the hub and the
 * browser-supplied `service` is ignored — this api is a read-only view of `service=anideck`.
 */

export const LOGS_SERVICE = 'anideck';

export const LOGS_FILTER_KEYS = [
  'level',
  'module',
  'q',
  'limit',
  'cursor',
  'order',
  'since',
  'until',
  'trace_id',
  'container',
] as const;

export type RawLogsQuery = Readonly<Record<string, unknown>>;

const firstString = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
};

/** Builds the upstream query with the forced `service=anideck` scope first. */
export const buildLogsSearch = (
  query: RawLogsQuery,
  extraKeys: readonly string[] = [],
): URLSearchParams => {
  const params = new URLSearchParams();
  params.set('service', LOGS_SERVICE);
  for (const key of [...LOGS_FILTER_KEYS, ...extraKeys]) {
    const value = firstString(query[key]);
    if (value !== undefined && value !== '') params.set(key, value);
  }
  return params;
};

/** Reads one header value from an Express request without trusting its shape. */
export const headerValue = (
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined => {
  const value = headers[name.toLowerCase()];
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim();
  if (Array.isArray(value)) return value[0]?.trim() || undefined;
  return undefined;
};
