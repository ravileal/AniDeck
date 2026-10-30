import { Inject, Injectable, Module } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { createDatabaseProviders, DATABASE_CONTEXT, REPOSITORY_TOKENS } from './nest.providers.js';
import type { DatabaseContext } from './index.js';

/**
 * Closes the knex pool when Nest shuts down (tests call `app.close()`, production gets SIGTERM).
 * Explicit `@Inject` keeps it working under vitest, where metadata emission is unavailable.
 */
@Injectable()
export class DatabaseLifecycle implements OnModuleDestroy {
  private readonly context: DatabaseContext;

  constructor(@Inject(DATABASE_CONTEXT) context: DatabaseContext) {
    this.context = context;
  }

  async onModuleDestroy(): Promise<void> {
    await this.context.close();
  }
}

/**
 * Importable database module: opens `DB_PATH` (migrating on boot) and exports the four repository
 * ports plus the raw context. HTTP routes belong to later phases; this module adds none.
 */
@Module({
  providers: [...createDatabaseProviders(), DatabaseLifecycle],
  exports: [DATABASE_CONTEXT, ...REPOSITORY_TOKENS],
})
export class DatabaseModule {}
