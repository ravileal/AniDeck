import { ConsoleLogger } from '@nestjs/common';
import type { ConsoleLoggerOptions } from '@nestjs/common';
import type { HubLogLevel } from './hub-log-emitter.js';

/**
 * Nest logger that preserves the normal ConsoleLogger stdout/stderr and also forwards each
 * application log to the hub through `HubLogSink` (spec 58). Pure mapping helpers keep the
 * context → module and method → level decisions in one place.
 */

export type HubLogMethod = 'log' | 'info' | 'warn' | 'error' | 'debug' | 'verbose' | 'fatal';

const LEVEL_BY_METHOD: Readonly<Record<HubLogMethod, HubLogLevel>> = Object.freeze({
  log: 'info',
  info: 'info',
  warn: 'warn',
  error: 'error',
  fatal: 'error',
  debug: 'debug',
  verbose: 'debug',
});

export const levelForMethod = (method: HubLogMethod): HubLogLevel => LEVEL_BY_METHOD[method];

const MODULE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^hub/i, 'hub'],
  [/^(grab|queue|download|torrent)/i, 'downloader'],
  [/^(import|library)/i, 'importer'],
  [/^(release|airing|scoring|series|metadata)/i, 'tracker'],
  [/^(player|playback|subtitle|watch)/i, 'player'],
];

/** Canonical hub module derived solely from the Nest logger context (spec 58). */
export const moduleForContext = (context: string | undefined): string => {
  const value = context?.trim() ?? '';
  if (value === '') return 'system';
  for (const [pattern, moduleName] of MODULE_RULES) {
    if (pattern.test(value)) return moduleName;
  }
  return 'system';
};

const BOOTSTRAP_NOISE =
  /^(RoutesResolver|RouterExplorer|InstanceLoader|NestFactory|NestApplication|NestApplicationContext|NestMicroservice|ModuleScanner|ModuleCompiler|DependenciesScanner|Scanner|Injector|ModuleTokenFactory|GraphInspector|MetadataScanner)$/;

/** Framework route/module loading output is stdout-only, never hub noise. */
export const isBootstrapNoise = (context: string | undefined): boolean =>
  BOOTSTRAP_NOISE.test(context?.trim() ?? '');

const formatValue = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.message || value.name;
  if (value === undefined) return '';
  if (typeof value === 'object' && value !== null) {
    try {
      const json = JSON.stringify(value);
      if (json !== undefined) return json;
    } catch {
      // Circular or unserializable optional parameter: fall back to String below.
    }
  }
  return String(value);
};

export const formatHubLogMessage = (messages: readonly unknown[]): string =>
  messages.map(formatValue).join(' ');

export interface HubLogSink {
  emit(input: { module: string; level: HubLogLevel; message: string }): void;
}

export class HubLogsLogger extends ConsoleLogger {
  private readonly sink: HubLogSink;

  constructor(
    sink: HubLogSink,
    contextOrOptions?: string | ConsoleLoggerOptions,
    options?: ConsoleLoggerOptions,
  ) {
    super(
      contextOrOptions as string,
      (typeof contextOrOptions === 'string' ? options : contextOrOptions) as ConsoleLoggerOptions,
    );
    this.sink = sink;
  }

  override log(message: unknown, ...optionalParams: unknown[]): void {
    super.log(message, ...optionalParams);
    this.forward('log', message, optionalParams);
  }

  info(message: unknown, ...optionalParams: unknown[]): void {
    super.log(message, ...optionalParams);
    this.forward('info', message, optionalParams);
  }

  override warn(message: unknown, ...optionalParams: unknown[]): void {
    super.warn(message, ...optionalParams);
    this.forward('warn', message, optionalParams);
  }

  override error(message: unknown, ...optionalParams: unknown[]): void {
    super.error(message, ...optionalParams);
    this.forward('error', message, optionalParams);
  }

  override debug(message: unknown, ...optionalParams: unknown[]): void {
    super.debug(message, ...optionalParams);
    this.forward('debug', message, optionalParams);
  }

  override verbose(message: unknown, ...optionalParams: unknown[]): void {
    super.verbose(message, ...optionalParams);
    this.forward('verbose', message, optionalParams);
  }

  override fatal(message: unknown, ...optionalParams: unknown[]): void {
    super.fatal(message, ...optionalParams);
    this.forward('fatal', message, optionalParams);
  }

  private forward(
    method: HubLogMethod,
    message: unknown,
    optionalParams: readonly unknown[],
  ): void {
    try {
      const consoleLevel = method === 'info' ? 'log' : method;
      if (!this.isLevelEnabled(consoleLevel)) return;
      const extracted =
        method === 'error' || method === 'fatal'
          ? this.getContextAndStackAndMessagesToPrint([message, ...optionalParams])
          : this.getContextAndMessagesToPrint([message, ...optionalParams]);
      const context = extracted.context ?? this.context;
      if (isBootstrapNoise(context)) return;
      this.sink.emit({
        module: moduleForContext(context),
        level: levelForMethod(method),
        message: formatHubLogMessage(extracted.messages),
      });
    } catch {
      // Logging must never break the application or stdout; the hub is best-effort.
    }
  }
}
