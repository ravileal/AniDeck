import { Global, Module } from '@nestjs/common';
import { loadConfig } from './config.js';
import type { AppConfig } from './config.js';

/** DI token for the frozen config object. Inject with `@Inject(APP_CONFIG)` (never by type). */
export const APP_CONFIG = 'ANIME_TRACKER_APP_CONFIG';

/**
 * Global because every feature module (metadata, indexers, queue, importer) reads config and none of
 * them should have to re-import the module or re-read `process.env`.
 *
 * Tests override this provider with `loadConfig({...})` so no test depends on the ambient env.
 */
@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: (): AppConfig => loadConfig(process.env),
    },
  ],
  exports: [APP_CONFIG],
})
export class AppConfigModule {}
