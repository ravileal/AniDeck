import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { nowIso } from '../db/codec.js';
import { TRANSLATION_JOBS_REPOSITORY } from '../db/nest.providers.js';
import type { TranslationJobsRepository } from '../db/ports.js';
import type { TranslationJob } from '../db/types.js';
import type { TranslationRequest } from '../player/player.port.js';
import { fingerprintOf, shouldAcceptPlaybackRequest } from './translation.policy.js';

/**
 * The seam the scheduler of Task 4 implements: the service never imports the scheduler (which
 * imports this module), so it wakes the queue through this port, injected optionally.
 */
export const TRANSLATION_WAKE_PORT = 'ANIDECK_TRANSLATION_WAKE_PORT';

export interface TranslationWakePort {
  wake(): Promise<void>;
}

/** What `enqueueForFile` needs to turn one library file into a translation job. */
export interface EnqueueTranslationFileInput {
  path: string;
  seriesId?: number;
  episode?: number;
  source: 'import' | 'playback';
}

/**
 * Job service of the translation control plane (Task 3).
 *
 * The service is the only place that reads the file identity (`stat` → fingerprint) and calls the
 * repository; the repository remains the single writer of the state transitions (`enqueue`).
 * Missing/unreadable files and repository failures never throw: an import or a playback must not
 * fail because translation could not be queued.
 */
@Injectable()
export class TranslationService {
  private readonly logger = new Logger(TranslationService.name);

  constructor(
    @Inject(TRANSLATION_JOBS_REPOSITORY)
    private readonly jobs: TranslationJobsRepository,
    @Optional()
    @Inject(TRANSLATION_WAKE_PORT)
    private readonly wakePort?: TranslationWakePort | null,
  ) {}

  /** Best-effort enqueue for a file the import just placed; `null` when nothing was queued. */
  async enqueueForFile(input: EnqueueTranslationFileInput): Promise<TranslationJob | null> {
    try {
      const fingerprint = await this.fingerprintOfPath(input.path);
      if (fingerprint === null) return null;
      const { job } = await this.jobs.enqueue({
        id: randomUUID(),
        path: input.path,
        fingerprint,
        at: nowIso(),
      });
      await this.wake();
      return job;
    } catch (error) {
      this.logger.debug(
        `could not enqueue ${input.source} translation for ${input.path}: ${describe(error)}`,
      );
      return null;
    }
  }

  /**
   * Playback request: `true` when the job is queued/prioritized or the same fingerprint is already
   * terminal (nothing left to do); `false` when the path is invalid, the file cannot be read or the
   * repository failed.
   */
  async requestForPlayback(request: TranslationRequest): Promise<boolean> {
    const path = typeof request?.path === 'string' ? request.path : '';
    if (path.trim() === '' || !isAbsolute(path)) {
      this.logger.warn('ignored a translation playback request with an empty or relative path');
      return false;
    }
    try {
      const fingerprint = await this.fingerprintOfPath(path);
      if (fingerprint === null) return false;
      const existing = await this.jobs.findByPath(path);
      if (shouldAcceptPlaybackRequest(existing, fingerprint) === 'ignore') return true;
      await this.jobs.enqueue({
        id: existing?.id ?? randomUUID(),
        path,
        fingerprint,
        at: nowIso(),
      });
      await this.wake();
      return true;
    } catch (error) {
      this.logger.warn(`could not request translation for ${path}: ${describe(error)}`);
      return false;
    }
  }

  /** Wakes the scheduler when one is bound; absent scheduler or wake failure is a no-op. */
  async wake(): Promise<void> {
    if (this.wakePort === null || this.wakePort === undefined) return;
    try {
      await this.wakePort.wake();
    } catch (error) {
      this.logger.warn(`translation scheduler wake failed: ${describe(error)}`);
    }
  }

  /** `size:mtime_ns` of a readable file, or `null` (logged at debug) when `stat` fails. */
  private async fingerprintOfPath(path: string): Promise<string | null> {
    try {
      const info = await stat(path);
      return fingerprintOf({ size: info.size, mtimeMs: info.mtimeMs });
    } catch (error) {
      this.logger.debug(`translation file is not readable: ${path}: ${describe(error)}`);
      return null;
    }
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
