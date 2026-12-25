import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { createTempDatabase } from '../../test/db/helpers.js';
import type { TempDatabase } from '../../test/db/helpers.js';
import { KnexTranslationJobsRepository } from '../db/repositories/translation-jobs.repository.js';
import type { TranslationJobsRepository } from '../db/ports.js';
import type { TranslationJob } from '../db/types.js';
import type { TranslationRequest } from '../player/player.port.js';
import { QueueTranslationDispatcher } from '../player/player.translation.js';
import { TranslationService, TRANSLATION_WAKE_PORT } from './translation.service.js';
import type { TranslationWakePort } from './translation.service.js';

vi.mock('node:fs/promises', () => ({ stat: vi.fn() }));

/**
 * Task 3: the translation job service. Every `TranslationJobStatus` is exercised through the
 * service with a real temporary repository and a faked `stat`, measuring the state before, the
 * answer of the call, and the stored row after — with positive and negative assertions.
 */

const PATH = '/animes/Show/ep01.mkv';
const SIZE = 1234;
const MTIME_MS = 1_700_000_000_000;
const FINGERPRINT = '1234:1700000000000000000';
const AT = '2026-12-25T10:00:00.000Z';

const statMock = vi.mocked(stat);

const fileStat = (size = SIZE, mtimeMs = MTIME_MS): Stats =>
  ({ size, mtimeMs }) as unknown as Stats;

const request = (overrides: Partial<TranslationRequest> = {}): TranslationRequest => ({
  downloadId: 'q1',
  seriesId: 12,
  season: 1,
  episode: 3,
  path: PATH,
  title: 'X',
  revision: 'none',
  ...overrides,
});

let temp: TempDatabase;
let repo: KnexTranslationJobsRepository;
let wake: ReturnType<typeof vi.fn<() => Promise<void>>>;
let service: TranslationService;

beforeEach(async () => {
  temp = await createTempDatabase();
  repo = new KnexTranslationJobsRepository(temp.context.knex);
  statMock.mockReset();
  statMock.mockResolvedValue(fileStat());
  wake = vi.fn(async () => undefined);
  service = new TranslationService(repo, { wake });
});

afterEach(async () => {
  await temp.cleanup();
});

const jobCount = async (): Promise<number> => {
  const rows = (await temp.context.knex('translation_jobs').count({ total: '*' })) as {
    total: number | string;
  }[];
  return Number(rows[0]?.total ?? 0);
};

/** Seeds a job in `status` through the real repository transitions, then applies row overrides. */
const seedJob = async (
  status: TranslationJob['status'],
  overrides: Partial<{
    path: string;
    fingerprint: string;
    attempts: number;
    deferCount: number;
    priority: number;
    reason: string | null;
  }> = {},
): Promise<TranslationJob> => {
  const first = await repo.enqueue({
    id: 'job-seed',
    path: overrides.path ?? PATH,
    fingerprint: overrides.fingerprint ?? FINGERPRINT,
    at: AT,
  });
  let job = first.job;
  if (status !== 'queued') {
    const claimed = await repo.claimDue('seed-owner', AT, 300_000);
    if (claimed === null) throw new Error('seed claim failed');
    job = claimed.job;
    if (status !== 'running') {
      const completed = await repo.complete(claimed.job.id, claimed.leaseToken, {
        status,
        reason: overrides.reason ?? null,
        attempts: overrides.attempts,
        deferCount: overrides.deferCount,
      });
      if (completed === null) throw new Error('seed complete failed');
      job = completed;
    }
  }
  return applyOverrides(job, overrides);
};

const applyOverrides = async (
  job: TranslationJob,
  overrides: Partial<{ priority: number; reason: string | null }>,
): Promise<TranslationJob> => {
  await temp.context
    .knex('translation_jobs')
    .where({ id: job.id })
    .update({
      priority: overrides.priority ?? job.priority,
      reason: overrides.reason === undefined ? job.reason : overrides.reason,
    });
  return (await repo.findById(job.id)) as TranslationJob;
};

describe('TranslationService.enqueueForFile', () => {
  it('enqueues an imported library file with its fingerprint', async () => {
    const job = await service.enqueueForFile({ path: PATH, source: 'import' });

    expect(statMock).toHaveBeenCalledWith(PATH);
    expect(job).toMatchObject({
      path: PATH,
      status: 'queued',
      fingerprint: FINGERPRINT,
      reason: null,
      attempts: 0,
      deferCount: 0,
      priority: 0,
    });
    expect(job?.id).toEqual(expect.any(String));
    expect(await repo.findByPath(PATH)).toEqual(job);
    expect(await jobCount()).toBe(1);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the library file is missing', async () => {
    statMock.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    await expect(
      service.enqueueForFile({ path: '/animes/gone.mkv', source: 'import' }),
    ).resolves.toBeNull();

    expect(await repo.findByPath('/animes/gone.mkv')).toBeNull();
    expect(await jobCount()).toBe(0);
    expect(wake).not.toHaveBeenCalled();
  });

  it('does not throw when the file is unreadable', async () => {
    statMock.mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));

    await expect(service.enqueueForFile({ path: PATH, source: 'import' })).resolves.toBeNull();

    expect(await repo.findByPath(PATH)).toBeNull();
    expect(wake).not.toHaveBeenCalled();
  });

  it('returns null and never throws when the repository fails', async () => {
    const failing = {
      enqueue: vi.fn(async () => {
        throw new Error('database is locked');
      }),
    } as unknown as TranslationJobsRepository;
    const isolated = new TranslationService(failing, { wake });

    await expect(isolated.enqueueForFile({ path: PATH, source: 'import' })).resolves.toBeNull();

    expect(failing.enqueue).toHaveBeenCalledTimes(1);
    expect(wake).not.toHaveBeenCalled();
  });

  it('keeps a terminal same-fingerprint job terminal on re-import', async () => {
    const before = await seedJob('done');

    const job = await service.enqueueForFile({ path: PATH, source: 'import' });

    expect(job).toMatchObject({ id: before.id, status: 'done', fingerprint: FINGERPRINT });
    expect(await jobCount()).toBe(1);
    // NEGATIVE: the terminal job is not requeued or reset.
    expect((await repo.findByPath(PATH))?.status).not.toBe('queued');
    expect((await repo.findByPath(PATH))?.updatedAt).toBe(before.updatedAt);
  });

  it('requeues a failed same-fingerprint job through the repository', async () => {
    const before = await seedJob('failed', { attempts: 3, reason: 'unexpected' });

    const job = await service.enqueueForFile({ path: PATH, source: 'import' });

    expect(job).toMatchObject({
      id: before.id,
      status: 'queued',
      reason: null,
      attempts: 0,
      priority: before.priority + 1,
    });
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('resets the job when the file fingerprint changed', async () => {
    const before = await seedJob('done');
    statMock.mockResolvedValueOnce(fileStat(SIZE + 1));

    const job = await service.enqueueForFile({ path: PATH, source: 'import' });

    expect(job).toMatchObject({
      id: before.id,
      status: 'queued',
      fingerprint: `${SIZE + 1}:1700000000000000000`,
      priority: 0,
      attempts: 0,
    });
    expect(await jobCount()).toBe(1);
    // NEGATIVE: the old terminal status is gone.
    expect((await repo.findByPath(PATH))?.status).not.toBe('done');
  });
});

describe('TranslationService.requestForPlayback', () => {
  it('enqueues a job when the file has no job yet', async () => {
    const accepted = await service.requestForPlayback(request());

    expect(accepted).toBe(true);
    const job = await repo.findByPath(PATH);
    expect(job).toMatchObject({ status: 'queued', fingerprint: FINGERPRINT });
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty or relative path without touching stat or the repository', async () => {
    await expect(service.requestForPlayback(request({ path: '' }))).resolves.toBe(false);
    await expect(service.requestForPlayback(request({ path: 'relative/ep01.mkv' }))).resolves.toBe(
      false,
    );

    expect(statMock).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(0);
    expect(wake).not.toHaveBeenCalled();
  });

  it('returns false when stat fails', async () => {
    statMock.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    await expect(service.requestForPlayback(request())).resolves.toBe(false);

    expect(await repo.findByPath(PATH)).toBeNull();
    expect(wake).not.toHaveBeenCalled();
  });

  it('returns false when the repository throws', async () => {
    const failing = {
      findByPath: vi.fn(async () => {
        throw new Error('database is locked');
      }),
    } as unknown as TranslationJobsRepository;
    const isolated = new TranslationService(failing, { wake });

    await expect(isolated.requestForPlayback(request())).resolves.toBe(false);

    expect(failing.findByPath).toHaveBeenCalledWith(PATH);
    expect(wake).not.toHaveBeenCalled();
  });

  it('prioritizes an existing queued job instead of publishing media.imported', async () => {
    const before = await seedJob('queued');
    const wakeSpy = vi.spyOn(service, 'wake');
    const dispatcher = new QueueTranslationDispatcher(service);

    await expect(dispatcher.request(request())).resolves.toBe(true);

    expect(wakeSpy).toHaveBeenCalledTimes(1);
    const after = await repo.findByPath(PATH);
    expect(after).toMatchObject({ id: before.id, status: 'queued', priority: 1 });
    expect(await jobCount()).toBe(1);
    // NEGATIVE: a duplicate row was not created and the job was not reset.
    expect(after?.attempts).toBe(before.attempts);
    expect(after?.priority).not.toBe(before.priority);
  });

  it('prioritizes an existing running job without resetting its lease or status', async () => {
    const before = await seedJob('running');

    const accepted = await service.requestForPlayback(request());

    expect(accepted).toBe(true);
    const after = await repo.findByPath(PATH);
    expect(after).toMatchObject({
      id: before.id,
      status: 'running',
      priority: before.priority + 1,
      leaseToken: before.leaseToken,
    });
    expect(after?.attempts).toBe(before.attempts);
  });

  it('prioritizes an existing deferred job keeping its defer count', async () => {
    const before = await seedJob('deferred', {
      attempts: 1,
      deferCount: 2,
      reason: 'retry_wait',
    });

    const accepted = await service.requestForPlayback(request());

    expect(accepted).toBe(true);
    const after = await repo.findByPath(PATH);
    expect(after).toMatchObject({
      id: before.id,
      status: 'deferred',
      priority: before.priority + 1,
      deferCount: 2,
      reason: 'retry_wait',
    });
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('requeues an existing failed job with the same fingerprint', async () => {
    const before = await seedJob('failed', { attempts: 3, reason: 'unexpected' });

    const accepted = await service.requestForPlayback(request());

    expect(accepted).toBe(true);
    const after = await repo.findByPath(PATH);
    expect(after).toMatchObject({
      id: before.id,
      status: 'queued',
      reason: null,
      attempts: 0,
      priority: before.priority + 1,
      leaseToken: null,
    });
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('ignores a done same-fingerprint job and reports it handled', async () => {
    const before = await seedJob('done');

    const accepted = await service.requestForPlayback(request());

    expect(accepted).toBe(true);
    expect(await repo.findByPath(PATH)).toEqual(before);
    // NEGATIVE: no priority bump, no wake and no extra row for an already translated file.
    expect(wake).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(1);
  });

  it('ignores a skipped same-fingerprint job and reports it handled', async () => {
    const before = await seedJob('skipped', { reason: 'has_pt' });

    const accepted = await service.requestForPlayback(request());

    expect(accepted).toBe(true);
    expect(await repo.findByPath(PATH)).toEqual(before);
    expect(wake).not.toHaveBeenCalled();
  });

  it('enqueues and resets when the fingerprint changed after a terminal job', async () => {
    const before = await seedJob('done');
    statMock.mockResolvedValueOnce(fileStat(SIZE + 10));

    const accepted = await service.requestForPlayback(request());

    expect(accepted).toBe(true);
    const after = await repo.findByPath(PATH);
    expect(after).toMatchObject({
      id: before.id,
      status: 'queued',
      fingerprint: `${SIZE + 10}:1700000000000000000`,
      priority: 0,
      attempts: 0,
      reason: null,
    });
    expect(wake).toHaveBeenCalledTimes(1);
  });
});

describe('TranslationService.wake', () => {
  it('is a safe no-op without a wake port', async () => {
    const isolated = new TranslationService(repo);
    await expect(isolated.wake()).resolves.toBeUndefined();
  });

  it('swallows a wake failure and still reports the job accepted', async () => {
    const failingWake: TranslationWakePort = {
      wake: vi.fn(async () => {
        throw new Error('scheduler down');
      }),
    };
    const isolated = new TranslationService(repo, failingWake);

    await expect(isolated.requestForPlayback(request())).resolves.toBe(true);
    expect(failingWake.wake).toHaveBeenCalledTimes(1);
    expect(await repo.findByPath(PATH)).toMatchObject({ status: 'queued' });
  });
});

describe('TRANSLATION_WAKE_PORT', () => {
  it('is the DI token used to bind the scheduler later', () => {
    expect(TRANSLATION_WAKE_PORT).toBe('ANIDECK_TRANSLATION_WAKE_PORT');
  });
});
