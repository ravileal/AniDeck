import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource, resetFakeEventSource, sourceCount } from '../test/fakeEventSource';
import { logsStreamUrl, openLogsStream } from './logsStream';
import type { LogRecordDTO } from './types';

describe('logsStream', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds a same-origin stream URL with filters and after, never service', () => {
    expect(logsStreamUrl({ level: 'warn', module: 'downloader', q: 'a b' }, 42)).toBe(
      '/api/v1/logs/stream?level=warn&module=downloader&q=a+b&after=42',
    );
    expect(logsStreamUrl({}, null)).toBe('/api/v1/logs/stream');
  });

  it('delivers ready/log frames, drops malformed ones and reports errors', () => {
    resetFakeEventSource();
    vi.stubGlobal('EventSource', FakeEventSource);
    const ready: Array<number | null> = [];
    const logs: LogRecordDTO[] = [];
    let serverErrors = 0;
    let transportErrors = 0;

    const close = openLogsStream({ level: 'error' }, 7, {
      onReady: (cursor) => ready.push(cursor),
      onLog: (record) => logs.push(record),
      onServerError: () => {
        serverErrors += 1;
      },
      onTransportError: () => {
        transportErrors += 1;
      },
    });
    expect(sourceCount()).toBe(1);
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe('/api/v1/logs/stream?level=error&after=7');

    source.emit('ready', { cursor: 7 });
    source.emitRaw('log', '{bad json');
    source.emitRaw('log', JSON.stringify({ id: 8, message: 'ok', level: 'error' }));
    source.emitRaw('error', JSON.stringify({ error: 'db_error' }));
    source.emit('error');
    expect(ready).toEqual([7]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ id: 8, message: 'ok', level: 'error' });
    expect(serverErrors).toBe(1);
    expect(transportErrors).toBe(1);

    close();
    close();
    expect(source.closed).toBe(true);
    source.emit('ready', { cursor: 8 });
    expect(ready).toHaveLength(1);
  });

  it('without EventSource reports a transport failure instead of throwing', () => {
    vi.stubGlobal('EventSource', undefined);
    let failed = 0;
    const close = openLogsStream({}, null, {
      onTransportError: () => {
        failed += 1;
      },
    });
    expect(failed).toBe(1);
    expect(() => close()).not.toThrow();
  });
});
