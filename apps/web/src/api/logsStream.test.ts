import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource, resetFakeEventSource, sourceCount } from '../test/fakeEventSource';
import { LOGS_STREAM_RECONNECT_MS, logsStreamUrl, openLogsStream } from './logsStream';
import type { LogRecordDTO } from './types';

const stubEventSource = (): void => {
  resetFakeEventSource();
  vi.stubGlobal('EventSource', FakeEventSource);
};

describe('logsStream', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('builds a same-origin stream URL with filters and after, never service', () => {
    expect(logsStreamUrl({ level: 'warn', module: 'downloader', q: 'a b' }, 42)).toBe(
      '/api/v1/logs/stream?level=warn&module=downloader&q=a+b&after=42',
    );
    expect(logsStreamUrl({}, null)).toBe('/api/v1/logs/stream');
  });

  it('delivers ready/log frames, drops malformed ones and reports a server error once', () => {
    stubEventSource();
    const ready: Array<number | null> = [];
    const logs: LogRecordDTO[] = [];
    let serverErrors = 0;

    const close = openLogsStream({ level: 'error' }, 7, {
      onReady: (cursor) => ready.push(cursor),
      onLog: (record) => logs.push(record),
      onServerError: () => {
        serverErrors += 1;
      },
    });
    expect(sourceCount()).toBe(1);
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe('/api/v1/logs/stream?level=error&after=7');

    source.emit('ready', { cursor: 7 });
    source.emitRaw('log', '{bad json');
    source.emitRaw('log', JSON.stringify({ id: 8, message: 'ok', level: 'error' }));
    source.emitRaw('error', JSON.stringify({ error: 'db_error' }));
    expect(ready).toEqual([7]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ id: 8, message: 'ok', level: 'error' });
    expect(serverErrors).toBe(1);
    expect(source.closed).toBe(true);

    close();
    close();
    source.emit('ready', { cursor: 9 });
    expect(ready).toHaveLength(1);
  });

  it('reconnects with the updated cursor and ignores frames from the stale source', () => {
    stubEventSource();
    vi.useFakeTimers();
    const logs: LogRecordDTO[] = [];
    let transportErrors = 0;
    const close = openLogsStream({ level: 'error' }, 7, {
      onLog: (record) => logs.push(record),
      onTransportError: () => {
        transportErrors += 1;
      },
    });

    const first = FakeEventSource.instances[0]!;
    expect(first.url).toBe('/api/v1/logs/stream?level=error&after=7');
    first.emit('ready', { cursor: 7 });
    first.emitRaw('log', JSON.stringify({ id: 8, message: 'primeiro', level: 'error' }));
    first.emit('error');
    expect(first.closed).toBe(true);
    expect(transportErrors).toBe(1);
    expect(sourceCount()).toBe(1);

    vi.advanceTimersByTime(LOGS_STREAM_RECONNECT_MS);
    expect(sourceCount()).toBe(2);
    const second = FakeEventSource.instances[1]!;
    expect(second.url).toBe('/api/v1/logs/stream?level=error&after=8');

    // Stale source after close: its replay must be ignored, and the new source continues from 9.
    first.emitRaw('log', JSON.stringify({ id: 9, message: 'stale', level: 'error' }));
    expect(logs.map((entry) => entry.message)).toEqual(['primeiro']);
    second.emit('ready', { cursor: 8 });
    second.emitRaw('log', JSON.stringify({ id: 9, message: 'segundo', level: 'error' }));
    expect(logs.map((entry) => entry.message)).toEqual(['primeiro', 'segundo']);
    close();
  });

  it('uses the ready cursor on reconnect when the initial stream had no after cursor', () => {
    stubEventSource();
    vi.useFakeTimers();
    openLogsStream({}, null, {});
    const first = FakeEventSource.instances[0]!;
    expect(first.url).toBe('/api/v1/logs/stream');

    first.emit('ready', { cursor: 10 });
    first.emit('error');
    vi.advanceTimersByTime(LOGS_STREAM_RECONNECT_MS);
    expect(sourceCount()).toBe(2);
    expect(FakeEventSource.instances[1]!.url).toBe('/api/v1/logs/stream?after=10');
  });

  it('closing during the reconnect wait cancels the timer; no EventSource degrades safely', () => {
    stubEventSource();
    vi.useFakeTimers();
    const close = openLogsStream({}, null, {});
    FakeEventSource.instances[0]!.emit('error');
    close();
    vi.advanceTimersByTime(LOGS_STREAM_RECONNECT_MS * 2);
    expect(sourceCount()).toBe(1);

    vi.useRealTimers();
    vi.stubGlobal('EventSource', undefined);
    let failed = 0;
    const noSource = openLogsStream({}, null, {
      onTransportError: () => {
        failed += 1;
      },
    });
    expect(failed).toBe(1);
    expect(() => noSource()).not.toThrow();
  });
});
