import 'reflect-metadata';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubLogEmitter } from './hub-log-emitter.js';
import {
  HubLogsLogger,
  formatHubLogMessage,
  isBootstrapNoise,
  levelForMethod,
  moduleForContext,
  type HubLogSink,
} from './hub-logs.logger.js';

const sinkOf = (): { sink: HubLogSink; emit: ReturnType<typeof vi.fn> } => {
  const emit = vi.fn<HubLogSink['emit']>();
  return { sink: { emit } as HubLogSink, emit };
};

const spyStreams = (): void => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('hub log level and module mapping (pure)', () => {
  it('maps Nest methods to canonical hub levels', () => {
    expect(levelForMethod('log')).toBe('info');
    expect(levelForMethod('info')).toBe('info');
    expect(levelForMethod('warn')).toBe('warn');
    expect(levelForMethod('error')).toBe('error');
    expect(levelForMethod('fatal')).toBe('error');
    expect(levelForMethod('debug')).toBe('debug');
    expect(levelForMethod('verbose')).toBe('debug');
  });

  it('derives canonical modules from context prefixes', () => {
    expect(moduleForContext('GrabService')).toBe('downloader');
    expect(moduleForContext('QueueLifecycleService')).toBe('downloader');
    expect(moduleForContext('DownloadAllService')).toBe('downloader');
    expect(moduleForContext('TorrentWatchdogService')).toBe('downloader');
    expect(moduleForContext('ImporterService')).toBe('importer');
    expect(moduleForContext('LibraryScanService')).toBe('importer');
    expect(moduleForContext('ReleaseFeed')).toBe('tracker');
    expect(moduleForContext('AiringScanService')).toBe('tracker');
    expect(moduleForContext('ScoringPreview')).toBe('tracker');
    expect(moduleForContext('PlayerService')).toBe('player');
    expect(moduleForContext('SubtitleStatus')).toBe('player');
    expect(moduleForContext('Bootstrap')).toBe('system');
    expect(moduleForContext('HealthController')).toBe('system');
    expect(moduleForContext('HubCommandClient')).toBe('hub');
    expect(moduleForContext(undefined)).toBe('system');
  });

  it('identifies framework bootstrap noise without flagging app contexts', () => {
    expect(isBootstrapNoise('RoutesResolver')).toBe(true);
    expect(isBootstrapNoise('RouterExplorer')).toBe(true);
    expect(isBootstrapNoise('InstanceLoader')).toBe(true);
    expect(isBootstrapNoise('NestApplication')).toBe(true);
    expect(isBootstrapNoise('GrabService')).toBe(false);
    expect(isBootstrapNoise('Bootstrap')).toBe(false);
    expect(isBootstrapNoise('HealthController')).toBe(false);
    expect(isBootstrapNoise(undefined)).toBe(false);
  });

  it('formats mixed optional message parts safely', () => {
    expect(formatHubLogMessage(['state', { episodes: 2 }, new Error('falhou')])).toBe(
      'state {"episodes":2} falhou',
    );
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(formatHubLogMessage([circular])).toBe('[object Object]');
  });
});

describe('HubLogsLogger', () => {
  it('forwards a GrabService log as downloader/info while preserving stdout', () => {
    spyStreams();
    const { sink, emit } = sinkOf();
    const logger = new HubLogsLogger(sink);

    logger.log('queued download 123 for release 7', 'GrabService');

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      module: 'downloader',
      level: 'info',
      message: 'queued download 123 for release 7',
    });
    const stdout = vi.mocked(process.stdout.write).mock.calls.map(([chunk]) => String(chunk));
    expect(stdout.join('')).toContain('queued download 123 for release 7');
  });

  it('keeps stdout for bootstrap noise but does not send it to the hub', () => {
    spyStreams();
    const { sink, emit } = sinkOf();
    const logger = new HubLogsLogger(sink);

    logger.log('Mapped {/health, GET} route', 'RoutesResolver');
    logger.log('AppModule dependencies initialized', 'InstanceLoader');

    expect(emit).not.toHaveBeenCalled();
    expect(vi.mocked(process.stdout.write)).toHaveBeenCalledTimes(2);
  });

  it('maps every logger method to the hub level and canonical module', () => {
    spyStreams();
    const { sink, emit } = sinkOf();
    const logger = new HubLogsLogger(sink);

    logger.log('a', 'GrabService');
    logger.info('b', 'ImporterService');
    logger.warn('c', 'ReleaseFeed');
    logger.error('d', 'PlaybackService');
    logger.debug('e', 'HubCommandClient');
    logger.verbose('f', 'LibraryScanService');
    logger.fatal('g', 'Bootstrap');

    const mapped = emit.mock.calls.map(
      ([input]) => `${String(input.level)}:${String(input.module)}`,
    );
    expect(mapped).toEqual([
      'info:downloader',
      'info:importer',
      'warn:tracker',
      'error:player',
      'debug:hub',
      'debug:importer',
      'error:system',
    ]);
  });

  it('uses the configured context and joins optional parameters into the message', () => {
    spyStreams();
    const { sink, emit } = sinkOf();
    const logger = new HubLogsLogger(sink, 'ImporterService');
    logger.log('arquivo importado', { episode: 3 });

    expect(emit).toHaveBeenCalledWith({
      module: 'importer',
      level: 'info',
      message: 'arquivo importado {"episode":3}',
    });
  });

  it('never breaks stdout when the sink throws', () => {
    spyStreams();
    const logger = new HubLogsLogger({
      emit: () => {
        throw new Error('sink down');
      },
    });

    expect(() => logger.log('ainda imprime', 'GrabService')).not.toThrow();
    expect(
      vi
        .mocked(process.stdout.write)
        .mock.calls.map(([chunk]) => String(chunk))
        .join(''),
    ).toContain('ainda imprime');
  });

  it('delivers a real Nest Logger GrabService record to a local HTTP hub stub', async () => {
    spyStreams();
    const received: Array<{
      method: string;
      url: string;
      headers: Record<string, string | string[] | undefined>;
      body: string;
    }> = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      request.on('end', () => {
        received.push({
          method: request.method ?? '',
          url: request.url ?? '',
          headers: request.headers,
          body,
        });
        response.writeHead(202, { 'content-type': 'application/json' });
        response.end('{"accepted":1}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const emitter = new HubLogEmitter({
      hubUrl: `http://127.0.0.1:${String(address.port)}`,
      token: 'scoped-secret',
      batchSize: 10,
      flushIntervalMs: 60_000,
    });
    const logger = new HubLogsLogger(emitter);
    try {
      Logger.overrideLogger(logger);
      new Logger('GrabService').log('queued download 123 for release 7');
      await emitter.flush();
    } finally {
      Logger.overrideLogger(new ConsoleLogger());
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    expect(received).toHaveLength(1);
    expect(received[0]!.method).toBe('POST');
    expect(received[0]!.url).toBe('/logs');
    expect(received[0]!.headers['x-log-token']).toBe('scoped-secret');
    expect(received[0]!.headers['content-type']).toContain('application/json');
    const records = JSON.parse(received[0]!.body) as Array<Record<string, unknown>>;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      service: 'anideck',
      module: 'downloader',
      level: 'info',
      message: 'queued download 123 for release 7',
    });
    expect(Number.isNaN(Date.parse(String(records[0]!['ts'])))).toBe(false);
    expect(received[0]!.body).not.toContain('scoped-secret');
    expect(vi.mocked(process.stdout.write).mock.calls.length).toBeGreaterThan(0);
  });
});
