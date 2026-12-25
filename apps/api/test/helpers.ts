import 'reflect-metadata';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConsoleLogger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { rawBodyOptions } from '@ravileal/anideck-event-hub';
import { AppModule } from '../src/app.module.js';
import { enableCors } from '../src/common/cors.js';
import { createValidationPipe } from '../src/common/validation.js';
import { loadConfig } from '../src/config/config.js';
import type { AppConfig } from '../src/config/config.js';
import { APP_CONFIG } from '../src/config/config.module.js';
import { installTranslatorCuesBodyParser } from '../src/translation/translator-cues.http.js';

/**
 * Test harness that boots the real `AppModule` with the same wiring as `main.ts`
 * (validation pipe, CORS, static ingress middleware, and `rawBodyOptions` — without the last one
 * every HMAC-verified delivery re-serializes the parsed body and fails with 401) so HTTP specs
 * assert production behaviour.
 *
 * The database is the in-memory SQLite file unless a spec passes its own path; the config provider
 * is overridden with `loadConfig(...)` so no spec depends on the ambient environment.
 */

export interface TestAppOptions {
  /** Extra environment for `loadConfig` (HUB_URL, WEB_DIST, secrets...). */
  env?: Record<string, string | undefined>;
  /** `:memory:` by default; a file path when the spec asserts the file is created. */
  dbPath?: string;
  /**
   * Provider overrides applied before `compile` — a spec that must substitute a real dependency
   * (a slow scan, an AniList double) without rebuilding the module.
   */
  overrides?: ReadonlyArray<{ provide: unknown; useValue: unknown }>;
}

export interface TestApp {
  app: NestExpressApplication;
  config: AppConfig;
}

export const createTestApp = async (options: TestAppOptions = {}): Promise<TestApp> => {
  const dbPath = options.dbPath ?? ':memory:';
  // The T1.1 database factory reads DB_PATH itself (it does not take APP_CONFIG), so keep both in sync.
  process.env.DB_PATH = dbPath;
  const config = loadConfig({
    TORRENT_WATCHDOG: '0',
    // The boot scan walks `LIBRARY_PATH`: off by default so a spec's library is exactly what it
    // wrote, and on only where the spec is about the boot (`LIBRARY_SCAN_ON_BOOT: '1'`).
    LIBRARY_SCAN_ON_BOOT: '0',
    ...options.env,
    DB_PATH: dbPath,
  });

  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config);
  for (const override of options.overrides ?? []) {
    builder.overrideProvider(override.provide).useValue(override.useValue);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>(rawBodyOptions);
  installTranslatorCuesBodyParser(app);
  app.useGlobalPipes(createValidationPipe());
  // Same call as `main.ts`: the CORS headers a spec asserts must be the ones the container sends.
  enableCors(app, config);
  await app.init();

  return { app, config };
};

/** Creates a throwaway directory shaped like a built Vite app (`index.html` + hashed asset). */
export const makeWebDist = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'anideck-web-'));
  writeFileSync(
    join(directory, 'index.html'),
    '<!doctype html><html><body><div id="root"></div></body></html>',
  );
  mkdirSync(join(directory, 'assets'), { recursive: true });
  writeFileSync(join(directory, 'assets', 'index-abc123.js'), 'console.log("bundle");');
  writeFileSync(join(directory, 'favicon.ico'), 'icon');
  return directory;
};

/** Path to a directory that is guaranteed not to contain a build. */
export const missingWebDist = (): string =>
  join(tmpdir(), `anideck-web-missing-${process.pid}-${Date.now()}`);

export type StubHubMode = 'healthy' | 'unhealthy' | 'hang';

export interface StubHub {
  readonly url: string;
  setMode(mode: StubHubMode): void;
  close(): Promise<void>;
}

/**
 * Real HTTP stub of the event-hub `/health` endpoint. Tests that expect `GET /health` to answer 200
 * need the hub side really answering: the api now reports `503 unhealthy` when either dependency is
 * down. `setMode` flips the dependency state for before/during/after transition specs.
 */
export const startStubHub = async (): Promise<StubHub> => {
  let mode: StubHubMode = 'healthy';
  const server = createServer((request, response) => {
    if (mode === 'hang') return;
    if (request.url !== '/health') {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    const status = mode === 'healthy' ? 200 : 503;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: mode === 'healthy' ? 'ok' : 'down' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    setMode(next: StubHubMode): void {
      mode = next;
      if (next !== 'hang') server.closeAllConnections();
    },
    close(): Promise<void> {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
