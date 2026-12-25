import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { rawBodyOptions } from '@ravileal/anideck-event-hub';
import { AppModule } from './app.module.js';
import { enableCors } from './common/cors.js';
import { traceMiddleware } from './common/trace.middleware.js';
import { createValidationPipe } from './common/validation.js';
import { APP_CONFIG } from './config/config.module.js';
import type { AppConfig } from './config/config.js';
import { HubLogEmitter } from './logs/hub-log-emitter.js';
import { HubLogsLogger } from './logs/hub-logs.logger.js';
import { resolveWebDist } from './static.js';
import { installTranslatorCuesBodyParser } from './translation/translator-cues.http.js';

/**
 * Boots the single HTTP ingress (task T1.3).
 *
 * Prefix rule: the api has **no** `setGlobalPrefix()`. Nest applies a global prefix to middleware
 * paths as well, and the web bundle has to be served from the root, outside `/api` — so the prefix
 * is declared by the controllers that need it (`@Controller('api/v1/series')` from phase P2 on) and
 * `/health` + `/config` stay at the root, exactly as docs/contracts.md requires.
 *
 * The static handler is applied by `AppModule` (see `static.ts` for why it is a middleware and not
 * `app.useStaticAssets`).
 */
async function bootstrap(): Promise<void> {
  // `rawBody` keeps the exact bytes the hub signed: without it every HMAC-verified delivery would
  // re-serialize the parsed JSON and fail with 401 (T4.3 base, wired here for the T6.2 sandbox).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...rawBodyOptions,
    bufferLogs: true,
  });
  const config = app.get<AppConfig>(APP_CONFIG);
  const hubLogs = new HubLogEmitter({
    hubUrl: config.hubUrl,
    token: config.hubLogsToken ?? '',
  });
  app.useLogger(new HubLogsLogger(hubLogs));
  app.flushLogs();
  const logger = new Logger('Bootstrap');

  app.use(traceMiddleware);
  // Route-scoped 4 MiB JSON parser for live cues, before Nest's 100 kb global parser.
  installTranslatorCuesBodyParser(app);
  app.useGlobalPipes(createValidationPipe());
  // The player runs on its own origin and calls `POST …/progress` from its page: without this the
  // browser's preflight (OPTIONS + `X-Player-Token`) is a 404 and the report never leaves the tab.
  // Same-origin traffic is untouched (no `Origin` header ⇒ no CORS headers to add) and the SSE feed
  // is a plain GET, so it keeps its own headers — see `common/cors.ts`.
  enableCors(app, config);
  // SIGTERM (docker stop) must close the knex pool, so let Nest run the shutdown hooks.
  app.enableShutdownHooks();
  process.once('beforeExit', () => {
    void hubLogs.flush();
  });

  await app.listen(config.apiPort, config.apiHost);
  logger.log(
    `api ${config.version} listening on http://${config.apiHost}:${config.apiPort} ` +
      `(db=${config.dbPath}, hub=${config.hubUrl}, web=${resolveWebDist(config.webDist)}, ` +
      `cors=${config.corsOrigins.length === 0 ? 'any origin' : config.corsOrigins.join(' ')})`,
  );
}

bootstrap().catch((error: unknown) => {
  // ConfigError lists every malformed variable; anything else is an unexpected boot failure.
  new Logger('Bootstrap').error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
