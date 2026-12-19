import type { LogRecordDTO, LogsPageDTO, LogsStatusDTO } from '../../api/types';

/**
 * Pure readers/formatters of the logs screen (spec 56). Every function accepts degraded data — a
 * null field, a missing list, an invalid `attrs` — and never throws at render time.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

const nullableText = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

const canonicalLevel = (value: unknown): string => {
  const raw = text(value, 'info').trim().toLowerCase();
  if (raw === 'success') return 'info';
  return ['debug', 'info', 'warn', 'error'].includes(raw) ? raw : 'info';
};

const finiteId = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

/** One wire record → the safe row the screen renders; non-objects are dropped. */
export const normalizeLogRecord = (value: unknown): LogRecordDTO | null => {
  if (!isRecord(value)) return null;
  const attrs = isRecord(value['attrs']) ? value['attrs'] : {};
  return {
    id: finiteId(value['id']),
    ts: text(value['ts']),
    received_at: text(value['received_at']),
    service: text(value['service'], 'anideck'),
    module: text(value['module'], 'system'),
    level: canonicalLevel(value['level']),
    message: text(value['message']),
    trace_id: nullableText(value['trace_id']),
    container: nullableText(value['container']),
    attrs,
  };
};

/** A list answer → a safe page even when `logs`, `total` or `modules` are absent/wrong. */
export const normalizeLogsPage = (value: unknown): LogsPageDTO => {
  const record = isRecord(value) ? value : {};
  const rows = Array.isArray(record['logs']) ? record['logs'] : [];
  const logs = rows
    .map(normalizeLogRecord)
    .filter((entry): entry is LogRecordDTO => entry !== null);
  const modulesRaw = Array.isArray(record['modules']) ? record['modules'] : [];
  const modules = [
    ...new Set(modulesRaw.filter((item): item is string => typeof item === 'string')),
  ];
  const total = record['total'];
  return {
    logs,
    next_cursor: typeof record['next_cursor'] === 'string' ? record['next_cursor'] : null,
    total: typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : logs.length,
    order: text(record['order'], 'asc'),
    modules,
  };
};

/** A status answer → safe fields; a malformed answer is an offline probe. */
export const normalizeLogsStatus = (value: unknown): LogsStatusDTO => {
  if (!isRecord(value)) {
    return { live: false, uptime_s: null, version: null, checked_at: '' };
  }
  const uptime = value['uptime_s'];
  const version = value['version'];
  return {
    live: value['live'] === true,
    uptime_s: typeof uptime === 'number' && Number.isFinite(uptime) && uptime >= 0 ? uptime : null,
    version: typeof version === 'string' && version.trim() !== '' ? version.trim() : null,
    checked_at: text(value['checked_at']),
  };
};

const LOG_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  logs_unavailable: 'Logs indisponíveis: o token de acesso aos logs não está configurado na API.',
  logs_upstream_auth: 'Logs indisponíveis: a API não foi autorizada pelo hub.',
  logs_upstream_error: 'Logs indisponíveis: o hub respondeu com um erro.',
  invalid_request: 'Filtros inválidos para a consulta de logs.',
  invalid_level: 'Filtro de nível inválido.',
  invalid_time: 'Intervalo de tempo inválido.',
};

/** Safe pt-BR copy for the error state; never exposes an English upstream message on screen. */
export const logsErrorMessage = (error: unknown): string => {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && LOG_ERROR_MESSAGES[code] !== undefined) {
      return LOG_ERROR_MESSAGES[code]!;
    }
  }
  return 'Não foi possível carregar os logs.';
};

/** `[HH:MM:SS]` in local 24h time; an unparsable/missing timestamp paints `--:--:--`. */
export const formatLogTime = (ts: string): string => {
  if (ts.trim() === '') return '--:--:--';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

export type LogDisplayLevel = 'SUCCESS' | 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

/** `level=info` + `attrs.outcome='success'` reads SUCCESS; otherwise canonical uppercase. */
export const logLevelLabel = (record: Pick<LogRecordDTO, 'level' | 'attrs'>): LogDisplayLevel => {
  const level = canonicalLevel(record.level);
  if (level === 'info' && record.attrs?.['outcome'] === 'success') return 'SUCCESS';
  if (level === 'debug') return 'DEBUG';
  if (level === 'warn') return 'WARN';
  if (level === 'error') return 'ERROR';
  return 'INFO';
};

/** `Uptime 04h 12m` payload: zero-padded two-digit hours/minutes, `—` when unknown. */
export const formatUptime = (seconds: number | null | undefined): string => {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  const whole = Math.floor(seconds);
  const hours = String(Math.floor(whole / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((whole % 3600) / 60)).padStart(2, '0');
  return `${hours}h ${minutes}m`;
};

/** pt-BR thousands separator: 1842 → `1.842`. */
export const formatLogTotal = (total: number): string =>
  new Intl.NumberFormat('pt-BR').format(Number.isFinite(total) ? Math.max(0, total) : 0);

/** Module is displayed uppercase, while the select stores/sends the raw API value. */
export const displayModule = (module: string): string =>
  module.trim() === '' ? 'SYSTEM' : module.toUpperCase();

/** Line text exactly as painted inside the monospaced list. */
export const formatLogLine = (record: LogRecordDTO): string =>
  `[${formatLogTime(record.ts)}] [${displayModule(record.module)}] ${logLevelLabel(record)} ${record.message}`;
