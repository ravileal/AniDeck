import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { createValidationPipe } from './common/validation.js';
import { APP_CONFIG } from './config/config.module.js';
import type { AppConfig } from './config/config.js';
import { resolveWebDist } from './static.js';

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
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get<AppConfig>(APP_CONFIG);
  const logger = new Logger('Bootstrap');

  app.useGlobalPipes(createValidationPipe());
  // SIGTERM (docker stop) must close the knex pool, so let Nest run the shutdown hooks.
  app.enableShutdownHooks();

  await app.listen(config.apiPort, config.apiHost);
  logger.log(
    `api ${config.version} listening on http://${config.apiHost}:${config.apiPort} ` +
      `(db=${config.dbPath}, hub=${config.hubUrl}, web=${resolveWebDist(config.webDist)})`,
  );
}

bootstrap().catch((error: unknown) => {
  // ConfigError lists every malformed variable; anything else is an unexpected boot failure.
  new Logger('Bootstrap').error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
