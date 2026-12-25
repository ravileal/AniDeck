import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { TranslationService } from './translation.service.js';

/**
 * Translation control plane (Tasks 1–4). Re-exporting `DatabaseModule` makes
 * `TRANSLATION_JOBS_REPOSITORY` available to every module that imports this one (Task 3 requires
 * the repository exported alongside the service). Task 4 adds the scheduler, controller and the
 * `TRANSLATION_WAKE_PORT` binding.
 */
@Module({
  imports: [DatabaseModule],
  providers: [TranslationService],
  exports: [TranslationService, DatabaseModule],
})
export class TranslationModule {}
