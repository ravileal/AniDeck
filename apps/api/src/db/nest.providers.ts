import type { Provider } from '@nestjs/common';
import { openDatabase } from './index.js';
import type { DatabaseContext } from './index.js';
import type {
  DescriptionCacheRepository,
  EpisodeProgressRepository,
  EpisodeRepository,
  OutboxRepository,
  PendingPlayerSessionsRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
  TranslationJobsRepository,
} from './ports.js';
import { KnexPendingPlayerSessionsRepository } from './repositories/pending-player-sessions.repository.js';
import { KnexTranslationJobsRepository } from './repositories/translation-jobs.repository.js';

/**
 * Nest provider factory for the persistence layer (T1.1). The repository classes themselves stay
 * Nest-free; this file is the only place that knows about tokens and the DI container.
 *
 * Tests and later modules inject by token (`@Inject(SERIES_REPOSITORY)`), never by class type: the
 * vitest/esbuild pipeline cannot emit `design:paramtypes`, so constructor-type injection would
 * silently resolve to `undefined` under test (see apps/api/vitest.config.ts).
 */

export const DATABASE_CONTEXT = 'ANIDECK_DATABASE_CONTEXT';
export const SERIES_REPOSITORY = 'ANIDECK_SERIES_REPOSITORY';
export const EPISODE_REPOSITORY = 'ANIDECK_EPISODE_REPOSITORY';
export const EPISODE_PROGRESS_REPOSITORY = 'ANIDECK_EPISODE_PROGRESS_REPOSITORY';
export const RELEASE_REPOSITORY = 'ANIDECK_RELEASE_REPOSITORY';
export const QUEUE_REPOSITORY = 'ANIDECK_QUEUE_REPOSITORY';
export const OUTBOX_REPOSITORY = 'ANIDECK_OUTBOX_REPOSITORY';
export const PLAYER_PENDING_SESSIONS_REPOSITORY = 'ANIDECK_PLAYER_PENDING_SESSIONS_REPOSITORY';
export const SETTINGS_REPOSITORY = 'ANIDECK_SETTINGS_REPOSITORY';
export const DESCRIPTION_REPOSITORY = 'ANIDECK_DESCRIPTION_REPOSITORY';
export const TRANSLATION_JOBS_REPOSITORY = 'ANIDECK_TRANSLATION_JOBS_REPOSITORY';

export const REPOSITORY_TOKENS = [
  SERIES_REPOSITORY,
  EPISODE_REPOSITORY,
  EPISODE_PROGRESS_REPOSITORY,
  RELEASE_REPOSITORY,
  QUEUE_REPOSITORY,
  OUTBOX_REPOSITORY,
  SETTINGS_REPOSITORY,
  DESCRIPTION_REPOSITORY,
  PLAYER_PENDING_SESSIONS_REPOSITORY,
  TRANSLATION_JOBS_REPOSITORY,
] as const;

export interface DatabaseProviderOptions {
  /** Overrides `DB_PATH`. */
  path?: string;
  /** Migrate on open; defaults to true for the running app. */
  migrate?: boolean;
}

export const createDatabaseProviders = (options: DatabaseProviderOptions = {}): Provider[] => [
  {
    provide: DATABASE_CONTEXT,
    useFactory: async (): Promise<DatabaseContext> =>
      openDatabase({ path: options.path, migrate: options.migrate ?? true }),
  },
  {
    provide: SERIES_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): SeriesRepository => context.series,
  },
  {
    provide: EPISODE_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): EpisodeRepository => context.episodes,
  },
  {
    provide: EPISODE_PROGRESS_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): EpisodeProgressRepository => context.progress,
  },
  {
    provide: RELEASE_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): ReleaseRepository => context.releases,
  },
  {
    provide: QUEUE_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): QueueRepository => context.queue,
  },
  {
    provide: OUTBOX_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): OutboxRepository => context.outbox,
  },
  {
    provide: SETTINGS_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): SettingsRepository => context.settings,
  },
  {
    provide: DESCRIPTION_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): DescriptionCacheRepository => context.descriptions,
  },
  {
    provide: PLAYER_PENDING_SESSIONS_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): PendingPlayerSessionsRepository =>
      new KnexPendingPlayerSessionsRepository(context.knex),
  },
  {
    provide: TRANSLATION_JOBS_REPOSITORY,
    inject: [DATABASE_CONTEXT],
    useFactory: (context: DatabaseContext): TranslationJobsRepository =>
      new KnexTranslationJobsRepository(context.knex),
  },
];
