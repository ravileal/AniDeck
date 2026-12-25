import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { QueueEventService } from '../../src/queue/queue.events.js';
import { TRANSLATION_JOBS_REPOSITORY } from '../../src/db/nest.providers.js';
import type { TranslationJobsRepository } from '../../src/db/ports.js';
import { createTestApp, missingWebDist } from '../helpers.js';

/**
 * Task 12 regression: the scheduler resolves `QueueEventService` through `ModuleRef` from
 * `TranslationModule`, while the provider lives in `AppModule`. The default `ModuleRef.get` is
 * strict (host module only), so the callback completed the job but silently skipped
 * `queue_item_translations` with "could not record subtitle status". This boots the real
 * `AppModule`, replaces `QueueEventService` with a recorder spy and proves the authenticated
 * callback reaches it.
 */

const TOKEN = 'test-translation-job-token';
const PATH = '/animes/Show/Show - S01E01.mkv';

const openApps: INestApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

describe('translation callback records subtitle status through the app recorder', () => {
  it('calls QueueEventService.recordSubtitleStatus when the authenticated callback completes a job', async () => {
    const recordSubtitleStatus = vi.fn(async () => ({ ok: true, recorded: true }));
    const { app } = await createTestApp({
      env: {
        WEB_DIST: missingWebDist(),
        TRANSLATION_JOB_TOKEN: TOKEN,
      },
      overrides: [{ provide: QueueEventService, useValue: { recordSubtitleStatus } }],
    });
    openApps.push(app);

    const jobs = app.get<TranslationJobsRepository>(TRANSLATION_JOBS_REPOSITORY);
    const now = new Date().toISOString();
    const { job } = await jobs.enqueue({
      id: 'job-callback-recording',
      path: PATH,
      fingerprint: '1234:1700000000000000000',
      at: now,
    });
    const claimed = await jobs.claimDue('test-owner', now, 300_000);
    expect(claimed?.job.id).toBe(job.id);

    const response = await request(app.getHttpServer())
      .post('/api/v1/events/translation-job')
      .set('X-Translation-Token', TOKEN)
      .send({
        job_id: job.id,
        lease_token: claimed?.leaseToken,
        status: 'ok',
        reason: '',
        seconds: 2,
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, accepted: true });
    expect(recordSubtitleStatus).toHaveBeenCalledTimes(1);
    expect(recordSubtitleStatus).toHaveBeenCalledWith({
      status: 'ok',
      file: PATH,
      path: PATH,
      reason: null,
      seconds: 2,
      tvdb_id: null,
    });
    expect((await jobs.findById(job.id))?.status).toBe('done');
  });
});
