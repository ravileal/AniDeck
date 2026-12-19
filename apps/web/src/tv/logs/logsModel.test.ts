import { describe, expect, it } from 'vitest';
import {
  displayModule,
  formatLogLine,
  formatLogTime,
  formatLogTotal,
  formatUptime,
  logLevelLabel,
  logsErrorMessage,
  normalizeLogRecord,
  normalizeLogsPage,
  normalizeLogsStatus,
} from './logsModel';

describe('logsModel formatters', () => {
  it('formats local 24h timestamps, module case, levels and SUCCESS from attrs.outcome', () => {
    const localTs = new Date(2026, 11, 18, 14, 5, 9).toISOString();
    expect(formatLogTime(localTs)).toBe('14:05:09');
    expect(formatLogTime('not-a-date')).toBe('--:--:--');
    expect(formatLogTime('')).toBe('--:--:--');

    expect(displayModule('downloader')).toBe('DOWNLOADER');
    expect(displayModule('   ')).toBe('SYSTEM');

    const base = {
      id: 1,
      ts: localTs,
      received_at: '',
      service: 'anideck',
      module: 'importer',
      level: 'info',
      message: 'ok',
      trace_id: null,
      container: null,
      attrs: { outcome: 'success' },
    };
    expect(logLevelLabel(base)).toBe('SUCCESS');
    expect(logLevelLabel({ ...base, attrs: { outcome: 'failure' } })).toBe('INFO');
    expect(logLevelLabel({ ...base, level: 'warn' })).toBe('WARN');
    expect(logLevelLabel({ ...base, level: 'error' })).toBe('ERROR');
    expect(logLevelLabel({ ...base, level: 'debug' })).toBe('DEBUG');
    expect(logLevelLabel({ ...base, level: 'weird', attrs: {} })).toBe('INFO');
    expect(formatLogLine(base)).toBe('[14:05:09] [IMPORTER] SUCCESS ok');
  });

  it('formats uptime with zero-padded hours/minutes and pt-BR thousands', () => {
    expect(formatUptime(15120)).toBe('04h 12m');
    expect(formatUptime(0)).toBe('00h 00m');
    expect(formatUptime(59)).toBe('00h 00m');
    expect(formatUptime(3600 * 100)).toBe('100h 00m');
    expect(formatUptime(null)).toBe('—');
    expect(formatUptime(undefined)).toBe('—');
    expect(formatUptime(-1)).toBe('—');
    expect(formatUptime(Number.NaN)).toBe('—');
    expect(formatLogTotal(1842)).toBe('1.842');
    expect(formatLogTotal(0)).toBe('0');
    expect(formatLogTotal(Number.NaN)).toBe('0');
  });
});

describe('logsErrorMessage', () => {
  it('maps api codes to pt-BR and never echoes an English upstream sentence', () => {
    expect(
      logsErrorMessage({
        code: 'logs_unavailable',
        message: 'Logs are not configured on this api',
      }),
    ).toBe('Logs indisponíveis: o token de acesso aos logs não está configurado na API.');
    expect(logsErrorMessage({ code: 'logs_upstream_auth' })).toContain('não foi autorizada');
    expect(logsErrorMessage({ code: 'logs_upstream_error' })).toContain('hub');
    expect(logsErrorMessage({ code: 'invalid_level' })).toBe('Filtro de nível inválido.');
    expect(logsErrorMessage({ code: 'other', message: 'raw upstream' })).toBe(
      'Não foi possível carregar os logs.',
    );
    expect(logsErrorMessage(null)).toBe('Não foi possível carregar os logs.');
  });
});

describe('logsModel degraded readers', () => {
  it('normalizes null fields, invalid attrs and unsupported levels without throwing', () => {
    const record = normalizeLogRecord({
      id: 'nope',
      ts: null,
      module: null,
      level: 'SUCCESS',
      message: null,
      attrs: 'not-an-object',
      trace_id: 123,
    });
    expect(record).toMatchObject({
      id: 0,
      ts: '',
      module: 'system',
      level: 'info',
      message: '',
      trace_id: null,
      container: null,
      attrs: {},
    });
    expect(normalizeLogRecord(null)).toBeNull();
    expect(normalizeLogRecord([])).toBeNull();
  });

  it('normalizes missing logs/modules/total and malformed status answers', () => {
    expect(normalizeLogsPage(null)).toEqual({
      logs: [],
      next_cursor: null,
      total: 0,
      order: 'asc',
      modules: [],
    });
    const page = normalizeLogsPage({
      logs: [{ id: 1, message: 'ok' }, 'bad', null],
      modules: ['system', 7, 'system'],
      total: 'weird',
    });
    expect(page.logs).toHaveLength(1);
    expect(page.logs[0]?.message).toBe('ok');
    expect(page.modules).toEqual(['system']);
    expect(page.total).toBe(1);

    expect(normalizeLogsStatus(null)).toEqual({
      live: false,
      uptime_s: null,
      version: null,
      checked_at: '',
    });
    expect(normalizeLogsStatus({ live: true, uptime_s: 'x', version: 3 })).toMatchObject({
      live: true,
      uptime_s: null,
      version: null,
    });
  });

  it('is deterministic for repeated calls', () => {
    const input = { logs: [{ id: 1, ts: '2026-12-18T17:00:00.000Z', message: 'x' }] };
    const first = JSON.stringify(normalizeLogsPage(input));
    for (let index = 0; index < 5; index += 1) {
      expect(JSON.stringify(normalizeLogsPage(input))).toBe(first);
    }
  });
});
