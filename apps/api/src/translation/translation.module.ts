import { Module } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { DatabaseModule } from '../db/database.module.js';
import { TRANSLATION_JOBS_REPOSITORY } from '../db/nest.providers.js';
import type { TranslationJobsRepository } from '../db/ports.js';
import { QueueEventService } from '../queue/queue.events.js';
import type { SubtitleStatusPayload } from '../queue/queue.contracts.js';
import { TranslationController } from './translation.controller.js';
import {
  SYSTEM_TRANSLATION_CLOCK,
  TRANSLATION_CLOCK,
  TranslationScheduler,
} from './translation.scheduler.js';
import type { TranslationClock, TranslationSchedulerDeps } from './translation.scheduler.js';
import { TranslationService, TRANSLATION_WAKE_PORT } from './translation.service.js';
import { TranslatorExecutorClient } from './translator-executor.client.js';

const TRANSLATION_SCHEDULER_DEPS = 'ANIDECK_TRANSLATION_SCHEDULER_DEPS';

/**
 * Translation control plane (Tasks 1–5). Re-exporting `DatabaseModule` makes
 * `TRANSLATION_JOBS_REPOSITORY` available to every module that imports this one (Task 3 requires
 * the repository exported alongside the service).
 *
 * The scheduler is wired through factories with explicit tokens (vitest/esbuild has no
 * `design:paramtypes`). `TranslationService` and the scheduler resolve each other's collaborators
 * lazily through `ModuleRef` because the wake port forms a cycle with `QueueEventService`:
 * scheduler → recorder → TranslationService → wake port → scheduler. `ModuleRef.get` defaults to
 * strict lookup (host module only), so resolving `QueueEventService` from the app module requires
 * `{ strict: false }`; without it the callback completed the job and skipped the local recording.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [TranslationController],
  providers: [
    {
      provide: TranslationService,
      inject: [TRANSLATION_JOBS_REPOSITORY, ModuleRef],
      useFactory: (jobs: TranslationJobsRepository, moduleRef: ModuleRef): TranslationService =>
        new TranslationService(jobs, {
          wake: async () => {
            const scheduler = moduleRef.get(TranslationScheduler);
            await scheduler.wake();
          },
        }),
    },
    {
      provide: TranslatorExecutorClient,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): TranslatorExecutorClient =>
        new TranslatorExecutorClient(config),
    },
    { provide: TRANSLATION_CLOCK, useValue: SYSTEM_TRANSLATION_CLOCK },
    {
      provide: TRANSLATION_SCHEDULER_DEPS,
      inject: [
        APP_CONFIG,
        TRANSLATION_JOBS_REPOSITORY,
        TranslatorExecutorClient,
        EVENT_PUBLISHER,
        TRANSLATION_CLOCK,
      ],
      useFactory: (
        config: AppConfig,
        jobs: TranslationJobsRepository,
        executor: TranslatorExecutorClient,
        publisher: EventPublisherPort,
        clock: TranslationClock,
      ) => ({ config, jobs, executor, publisher, clock }),
    },
    {
      provide: TranslationScheduler,
      inject: [TRANSLATION_SCHEDULER_DEPS, ModuleRef],
      useFactory: (
        deps: Omit<TranslationSchedulerDeps, 'queueEvents'>,
        moduleRef: ModuleRef,
      ): TranslationScheduler =>
        new TranslationScheduler({
          ...deps,
          queueEvents: {
            recordSubtitleStatus: (payload: SubtitleStatusPayload) =>
              moduleRef.get(QueueEventService, { strict: false }).recordSubtitleStatus(payload),
          },
        }),
    },
    { provide: TRANSLATION_WAKE_PORT, useExisting: TranslationScheduler },
  ],
  exports: [
    TranslationService,
    TranslationScheduler,
    TranslatorExecutorClient,
    TRANSLATION_WAKE_PORT,
    DatabaseModule,
  ],
})
export class TranslationModule {}
