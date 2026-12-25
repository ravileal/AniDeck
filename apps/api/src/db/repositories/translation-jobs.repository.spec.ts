import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTempDatabase } from '../../../test/db/helpers.js';
import type { TempDatabase } from '../../../test/db/helpers.js';
import { KnexTranslationJobsRepository } from './translation-jobs.repository.js';

/**
 * Task 1 of the translation control plane: the DB-backed job queue and the single `translator`
 * lease. State coverage: every `TranslationJobStatus` is reached, every legal transition is
 * measured before/during/after with positive and negative assertions, and the stale-token and
 * expired-lease paths are rejected explicitly.
 */

let temp: TempDatabase;
let repo: KnexTranslationJobsRepository;

beforeEach(async () => {
  temp = await createTempDatabase();
  repo = new KnexTranslationJobsRepository(temp.context.knex);
});

afterEach(async () => {
  await temp.cleanup();
});

const leaseRows = async (): Promise<{ name: string; owner: string; expires_at: string }[]> =>
  temp.context.knex('translation_lease').select('name', 'owner', 'expires_at').orderBy('name');

const jobCount = async (): Promise<number> => {
  const rows = (await temp.context.knex('translation_jobs').count({ total: '*' })) as {
    total: number | string;
  }[];
  return Number(rows[0]?.total ?? 0);
};

describe('KnexTranslationJobsRepository enqueue', () => {
  it('enqueues once per path, resets on fingerprint change and ignores terminal duplicates', async () => {
    const first = await repo.enqueue({
      id: 'j1',
      path: '/animes/x.mkv',
      fingerprint: '10:100',
      at: '2026-12-25T10:00:00.000Z',
    });
    expect(first.created).toBe(true);
    expect(first.reset).toBe(true);
    expect(first.job).toMatchObject({
      id: 'j1',
      status: 'queued',
      reason: null,
      attempts: 0,
      deferCount: 0,
      priority: 0,
      nextAttemptAt: '2026-12-25T10:00:00.000Z',
      leaseToken: null,
      leaseExpiresAt: null,
      lastError: null,
    });
    expect(await repo.findById('j1')).toEqual(first.job);
    expect(await repo.findByPath('/animes/x.mkv')).toEqual(first.job);

    const duplicate = await repo.enqueue({
      id: 'j2',
      path: '/animes/x.mkv',
      fingerprint: '10:100',
      at: '2026-12-25T10:01:00.000Z',
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.reset).toBe(false);
    expect(duplicate.job.id).toBe('j1');
    expect(duplicate.job.priority).toBe(1);
    expect(await jobCount()).toBe(1);

    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:01:00.000Z', 300_000);
    expect(claimed?.job.id).toBe('j1');
    const completed = await repo.complete('j1', claimed!.leaseToken, {
      status: 'done',
      reason: null,
    });
    expect(completed?.status).toBe('done');

    // terminal + mesmo fingerprint: não reenfileira
    const terminal = await repo.enqueue({
      id: 'j3',
      path: '/animes/x.mkv',
      fingerprint: '10:100',
      at: '2026-12-25T10:02:00.000Z',
    });
    expect(terminal.created).toBe(false);
    expect(terminal.reset).toBe(false);
    expect(terminal.job.id).toBe('j1');
    expect(terminal.job.status).toBe('done');
    expect(terminal.job.priority).toBe(1);
    expect(await jobCount()).toBe(1);

    // fingerprint novo: reseta para queued
    const changed = await repo.enqueue({
      id: 'j4',
      path: '/animes/x.mkv',
      fingerprint: '20:200',
      at: '2026-12-25T10:03:00.000Z',
    });
    expect(changed.created).toBe(false);
    expect(changed.reset).toBe(true);
    expect(changed.job.id).toBe('j1');
    expect(changed.job.status).toBe('queued');
    expect(changed.job.fingerprint).toBe('20:200');
    expect(changed.job.attempts).toBe(0);
    expect(changed.job.deferCount).toBe(0);
    expect(changed.job.priority).toBe(0);
    expect(changed.job.nextAttemptAt).toBe('2026-12-25T10:03:00.000Z');
    expect(changed.job.reason).toBeNull();
    expect(changed.job.lastError).toBeNull();
    expect(changed.job.leaseToken).toBeNull();
    expect(changed.job.leaseExpiresAt).toBeNull();
    expect(await jobCount()).toBe(1);
  });

  it('bumps priority for active duplicates without touching running state', async () => {
    await repo.enqueue({
      id: 'j1',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(claimed?.job.status).toBe('running');
    expect(claimed?.job.leaseToken).toBe(claimed?.leaseToken);

    const during = await repo.enqueue({
      id: 'j2',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:30.000Z',
    });
    expect(during.created).toBe(false);
    expect(during.reset).toBe(false);
    expect(during.job.priority).toBe(1);
    expect(during.job.status).toBe('running');
    expect(during.job.leaseToken).toBe(claimed?.leaseToken);
    expect(during.job.leaseExpiresAt).toBe('2026-12-25T10:05:00.000Z');
    expect(await jobCount()).toBe(1);
  });

  it('releases the same-run lease when a running job fingerprint changes', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(claimed?.job.status).toBe('running');
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-1', expires_at: '2026-12-25T10:05:00.000Z' },
    ]);

    const changed = await repo.enqueue({
      id: 'b',
      path: '/animes/a.mkv',
      fingerprint: '2:2',
      at: '2026-12-25T10:03:00.000Z',
    });
    expect(changed).toMatchObject({ created: false, reset: true });
    expect(changed.job).toMatchObject({
      id: 'a',
      status: 'queued',
      fingerprint: '2:2',
      nextAttemptAt: '2026-12-25T10:03:00.000Z',
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(await leaseRows()).toEqual([]);
    expect(await repo.nextDueAt()).toBe('2026-12-25T10:03:00.000Z');

    const reclaimed = await repo.claimDue('owner-2', '2026-12-25T10:03:00.000Z', 300_000);
    expect(reclaimed?.job.id).toBe('a');
    expect(reclaimed?.job.status).toBe('running');
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-2', expires_at: '2026-12-25T10:08:00.000Z' },
    ]);
  });

  it('does not release another run lease when a stale running job fingerprint changes', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'b',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    const second = await repo.claimDue('owner-2', '2026-12-25T10:06:00.000Z', 300_000);
    expect(second?.job.id).toBe('b');

    const changed = await repo.enqueue({
      id: 'a2',
      path: '/animes/a.mkv',
      fingerprint: '2:2',
      at: '2026-12-25T10:07:00.000Z',
    });
    expect(changed).toMatchObject({ created: false, reset: true });
    expect(changed.job).toMatchObject({ id: 'a', status: 'queued', fingerprint: '2:2' });
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-2', expires_at: '2026-12-25T10:11:00.000Z' },
    ]);
    expect(await repo.claimDue('owner-3', '2026-12-25T10:07:00.000Z', 300_000)).toBeNull();
    expect(await repo.findById('b')).toMatchObject({
      status: 'running',
      leaseToken: second?.leaseToken,
    });
  });

  it('ignores both terminal states for the same fingerprint', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'b',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });

    const first = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    await repo.complete('a', first!.leaseToken, { status: 'skipped', reason: 'has_pt' });
    const second = await repo.claimDue('owner-1', '2026-12-25T10:00:01.000Z', 300_000);
    await repo.complete('b', second!.leaseToken, { status: 'done', reason: null });

    const skipped = await repo.enqueue({
      id: 'a2',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:01:00.000Z',
    });
    const done = await repo.enqueue({
      id: 'b2',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:01:00.000Z',
    });
    expect(skipped).toMatchObject({ created: false, reset: false });
    expect(skipped.job).toMatchObject({
      id: 'a',
      status: 'skipped',
      reason: 'has_pt',
      priority: 0,
    });
    expect(done).toMatchObject({ created: false, reset: false });
    expect(done.job).toMatchObject({ id: 'b', status: 'done', reason: null, priority: 0 });
    expect(await jobCount()).toBe(2);
  });

  it('requeues a failed job with attempts reset and priority bumped', async () => {
    await repo.enqueue({
      id: 'j1',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    const failed = await repo.complete('j1', claimed!.leaseToken, {
      status: 'failed',
      reason: 'mux_failed',
      attempts: 3,
      nextAttemptAt: '2026-12-25T10:05:00.000Z',
      lastError: 'ffmpeg_exit_1',
    });
    expect(failed).toMatchObject({
      status: 'failed',
      reason: 'mux_failed',
      attempts: 3,
      lastError: 'ffmpeg_exit_1',
    });

    const again = await repo.enqueue({
      id: 'j2',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:10:00.000Z',
    });
    expect(again.created).toBe(false);
    expect(again.reset).toBe(false);
    expect(again.job).toMatchObject({
      id: 'j1',
      status: 'queued',
      reason: null,
      attempts: 0,
      priority: 1,
      nextAttemptAt: '2026-12-25T10:10:00.000Z',
      lastError: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(await jobCount()).toBe(1);
  });
});

describe('KnexTranslationJobsRepository requestAgain', () => {
  it('returns null when no job exists for the path', async () => {
    expect(
      await repo.requestAgain('/animes/missing.mkv', '1:1', '2026-12-25T10:00:00.000Z'),
    ).toBeNull();
  });

  it('prioritizes active jobs, requeues failed ones, resets a new fingerprint and ignores terminals', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });

    const prioritized = await repo.requestAgain('/animes/a.mkv', '1:1', '2026-12-25T10:01:00.000Z');
    expect(prioritized).toMatchObject({ id: 'a', status: 'queued', priority: 1 });

    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:01:00.000Z', 300_000);
    await repo.complete('a', claimed!.leaseToken, { status: 'done', reason: null });
    expect(await repo.requestAgain('/animes/a.mkv', '1:1', '2026-12-25T10:02:00.000Z')).toBeNull();
    expect(await repo.findById('a')).toMatchObject({ status: 'done', priority: 1 });

    const reset = await repo.requestAgain('/animes/a.mkv', '2:2', '2026-12-25T10:03:00.000Z');
    expect(reset).toMatchObject({
      id: 'a',
      fingerprint: '2:2',
      status: 'queued',
      priority: 0,
      attempts: 0,
    });

    const claimedAgain = await repo.claimDue('owner-1', '2026-12-25T10:03:00.000Z', 300_000);
    await repo.complete('a', claimedAgain!.leaseToken, {
      status: 'failed',
      reason: 'unexpected',
      attempts: 3,
      lastError: 'boom',
    });
    const requeued = await repo.requestAgain('/animes/a.mkv', '2:2', '2026-12-25T10:04:00.000Z');
    expect(requeued).toMatchObject({
      id: 'a',
      status: 'queued',
      attempts: 0,
      priority: 1,
      lastError: null,
    });

    const claimedThird = await repo.claimDue('owner-1', '2026-12-25T10:04:00.000Z', 300_000);
    await repo.complete('a', claimedThird!.leaseToken, { status: 'skipped', reason: 'has_pt' });
    expect(await repo.requestAgain('/animes/a.mkv', '2:2', '2026-12-25T10:05:00.000Z')).toBeNull();
    expect(await repo.findById('a')).toMatchObject({ status: 'skipped' });
  });
});

describe('KnexTranslationJobsRepository claimDue', () => {
  it('claims one due job under a single lease and returns null while the lease is live', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'b',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const first = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(first?.job.id).toBe('a');
    expect(first?.job.status).toBe('running');
    expect(first?.job.leaseToken).toBe(first?.leaseToken);
    expect(first?.job.leaseExpiresAt).toBe('2026-12-25T10:05:00.000Z');
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-1', expires_at: '2026-12-25T10:05:00.000Z' },
    ]);
    expect(await repo.claimDue('owner-2', '2026-12-25T10:00:01.000Z', 300_000)).toBeNull();
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-1', expires_at: '2026-12-25T10:05:00.000Z' },
    ]);
    expect(await repo.findById('b')).toMatchObject({ status: 'queued', leaseToken: null });
  });

  it('returns null and releases the lease when no job is due yet', async () => {
    expect(await repo.claimDue('owner-1', '2026-12-25T09:59:00.000Z', 300_000)).toBeNull();
    expect(await leaseRows()).toEqual([]);

    await repo.enqueue({
      id: 'later',
      path: '/animes/later.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    expect(await repo.claimDue('owner-1', '2026-12-25T09:59:59.000Z', 300_000)).toBeNull();
    expect(await leaseRows()).toEqual([]);
    expect(await repo.findById('later')).toMatchObject({ status: 'queued', leaseToken: null });
  });

  it('claims by priority descending, then due time, created time and path ascending', async () => {
    await repo.enqueue({
      id: 'z',
      path: '/animes/z.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'late',
      path: '/animes/late.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:05:00.000Z',
    });
    // Priority 2 beats the alphabetical and due-time tie-breaks.
    await repo.requestAgain('/animes/z.mkv', '1:1', '2026-12-25T10:00:01.000Z');
    await repo.requestAgain('/animes/z.mkv', '1:1', '2026-12-25T10:00:02.000Z');

    const first = await repo.claimDue('owner-1', '2026-12-25T10:01:00.000Z', 300_000);
    expect(first?.job.id).toBe('z');
    expect(first?.job.priority).toBe(2);
    await repo.complete('z', first!.leaseToken, { status: 'done', reason: null });

    const second = await repo.claimDue('owner-1', '2026-12-25T10:01:01.000Z', 300_000);
    expect(second?.job.id).toBe('a');
    await repo.complete('a', second!.leaseToken, { status: 'done', reason: null });

    expect(await repo.claimDue('owner-1', '2026-12-25T10:01:02.000Z', 300_000)).toBeNull();
    const late = await repo.claimDue('owner-1', '2026-12-25T10:05:00.000Z', 300_000);
    expect(late?.job.id).toBe('late');
  });

  it('claims a deferred job once its next attempt is due', async () => {
    await repo.enqueue({
      id: 'd',
      path: '/animes/d.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const first = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    await repo.complete('d', first!.leaseToken, {
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      nextAttemptAt: '2026-12-25T10:01:00.000Z',
      lastError: 'lease_expired',
    });
    expect(await repo.findById('d')).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      nextAttemptAt: '2026-12-25T10:01:00.000Z',
    });
    expect(await repo.claimDue('owner-1', '2026-12-25T10:00:30.000Z', 300_000)).toBeNull();
    const again = await repo.claimDue('owner-1', '2026-12-25T10:01:00.000Z', 300_000);
    expect(again?.job.id).toBe('d');
    expect(again?.job.status).toBe('running');
  });
});

describe('KnexTranslationJobsRepository complete', () => {
  it('rejects a stale token and completes with the valid token, clearing the lease', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(await repo.complete('a', 'stale-token', { status: 'done', reason: null })).toBeNull();
    expect(await repo.findById('a')).toMatchObject({
      status: 'running',
      leaseToken: claimed!.leaseToken,
    });
    expect(await leaseRows()).toHaveLength(1);

    const done = await repo.complete('a', claimed!.leaseToken, { status: 'done', reason: null });
    expect(done).toMatchObject({
      id: 'a',
      status: 'done',
      reason: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(await leaseRows()).toEqual([]);
    expect(
      await repo.complete('a', claimed!.leaseToken, { status: 'done', reason: null }),
    ).toBeNull();
    expect(
      await repo.complete('unknown', claimed!.leaseToken, { status: 'done', reason: null }),
    ).toBeNull();
  });

  it('writes every result field and clears the running lease fields', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    const updated = await repo.complete('a', claimed!.leaseToken, {
      status: 'deferred',
      reason: 'no_space',
      attempts: 0,
      deferCount: 2,
      nextAttemptAt: '2026-12-25T10:30:00.000Z',
      lastError: 'disk_full',
    });
    expect(updated).toMatchObject({
      status: 'deferred',
      reason: 'no_space',
      attempts: 0,
      deferCount: 2,
      priority: 0,
      nextAttemptAt: '2026-12-25T10:30:00.000Z',
      leaseToken: null,
      leaseExpiresAt: null,
      lastError: 'disk_full',
    });
    expect(await repo.findById('a')).toEqual(updated);
    expect(await leaseRows()).toEqual([]);
  });

  it('does not release a newer live lease when a stale running job completes', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'b',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'c',
      path: '/animes/c.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const first = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(first?.job.id).toBe('a');
    const second = await repo.claimDue('owner-2', '2026-12-25T10:06:00.000Z', 300_000);
    expect(second?.job.id).toBe('b');
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-2', expires_at: '2026-12-25T10:11:00.000Z' },
    ]);

    const late = await repo.complete('a', first!.leaseToken, { status: 'done', reason: null });
    expect(late?.status).toBe('done');
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-2', expires_at: '2026-12-25T10:11:00.000Z' },
    ]);
    expect(await repo.claimDue('owner-3', '2026-12-25T10:06:30.000Z', 300_000)).toBeNull();
    expect(await repo.findById('b')).toMatchObject({
      status: 'running',
      leaseToken: second?.leaseToken,
    });
    expect(await repo.findById('c')).toMatchObject({ status: 'queued', leaseToken: null });

    const doneB = await repo.complete('b', second!.leaseToken, { status: 'done', reason: null });
    expect(doneB?.status).toBe('done');
    expect(await leaseRows()).toEqual([]);
  });

  it('preserves existing counters and next attempt when the result omits them', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    const updated = await repo.complete('a', claimed!.leaseToken, {
      status: 'skipped',
      reason: 'no_translatable_subtitle',
    });
    expect(updated).toMatchObject({
      status: 'skipped',
      reason: 'no_translatable_subtitle',
      attempts: 0,
      deferCount: 0,
      nextAttemptAt: '2026-12-25T10:00:00.000Z',
      lastError: null,
    });
  });
});

describe('KnexTranslationJobsRepository lease management', () => {
  it('renews only for the current owner and extends the running job expiry', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(await repo.renewLease('translator', 'owner-2', '2026-12-25T10:10:00.000Z')).toBe(false);
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-1', expires_at: '2026-12-25T10:05:00.000Z' },
    ]);
    expect(await repo.findById('a')).toMatchObject({
      leaseToken: claimed!.leaseToken,
      leaseExpiresAt: '2026-12-25T10:05:00.000Z',
    });

    expect(await repo.renewLease('translator', 'owner-1', '2026-12-25T10:10:00.000Z')).toBe(true);
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-1', expires_at: '2026-12-25T10:10:00.000Z' },
    ]);
    expect(await repo.findById('a')).toMatchObject({
      status: 'running',
      leaseToken: claimed!.leaseToken,
      leaseExpiresAt: '2026-12-25T10:10:00.000Z',
    });

    const decide = vi.fn(() => ({ status: 'deferred' as const, reason: 'retry_wait' }));
    expect(await repo.recoverExpired('2026-12-25T10:06:00.000Z', decide)).toEqual([]);
    expect(decide).not.toHaveBeenCalled();
    expect(await repo.findById('a')).toMatchObject({ status: 'running' });
    expect(await leaseRows()).toHaveLength(1);
  });

  it('renews only the running job under the current lease, leaving stale running jobs expired', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'b',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    const second = await repo.claimDue('owner-2', '2026-12-25T10:06:00.000Z', 300_000);
    expect(second?.job.id).toBe('b');
    expect(await repo.findById('a')).toMatchObject({
      status: 'running',
      leaseExpiresAt: '2026-12-25T10:05:00.000Z',
    });
    expect(await repo.findById('b')).toMatchObject({
      status: 'running',
      leaseExpiresAt: '2026-12-25T10:11:00.000Z',
    });

    expect(await repo.renewLease('translator', 'owner-2', '2026-12-25T10:12:00.000Z')).toBe(true);
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-2', expires_at: '2026-12-25T10:12:00.000Z' },
    ]);
    expect(await repo.findById('a')).toMatchObject({
      status: 'running',
      leaseExpiresAt: '2026-12-25T10:05:00.000Z',
    });
    expect(await repo.findById('b')).toMatchObject({
      status: 'running',
      leaseToken: second?.leaseToken,
      leaseExpiresAt: '2026-12-25T10:12:00.000Z',
    });

    const decide = vi.fn((job) => ({
      status: 'deferred' as const,
      reason: 'retry_wait',
      attempts: job.attempts + 1,
      nextAttemptAt: '2026-12-25T10:13:00.000Z',
      lastError: 'lease_expired',
    }));
    const recovered = await repo.recoverExpired('2026-12-25T10:06:00.000Z', decide);
    expect(recovered.map((job) => job.id)).toEqual(['a']);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(await repo.findById('a')).toMatchObject({ status: 'deferred' });
    expect(await repo.findById('b')).toMatchObject({
      status: 'running',
      leaseExpiresAt: '2026-12-25T10:12:00.000Z',
    });
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-2', expires_at: '2026-12-25T10:12:00.000Z' },
    ]);
  });

  it('releases only a matching owner', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    await repo.releaseLease('translator', 'owner-2');
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-1', expires_at: '2026-12-25T10:05:00.000Z' },
    ]);
    await repo.releaseLease('translator', 'owner-1');
    expect(await leaseRows()).toEqual([]);
    expect(await repo.findById('a')).toMatchObject({ status: 'running' });
  });
});

describe('KnexTranslationJobsRepository recoverExpired', () => {
  it('recovers an expired lease, applies the decision and releases the expired lease', async () => {
    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(await repo.complete('a', 'stale-token', { status: 'done', reason: null })).toBeNull();
    expect(
      await repo.complete('a', claimed!.leaseToken, { status: 'done', reason: null }),
    ).not.toBeNull();

    await repo.enqueue({
      id: 'b',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);

    const decide = vi.fn((job) => ({
      status: 'deferred' as const,
      reason: 'retry_wait',
      attempts: job.attempts + 1,
      nextAttemptAt: '2026-12-25T10:07:00.000Z',
      lastError: 'lease_expired',
    }));
    expect(await repo.recoverExpired('2026-12-25T10:04:59.000Z', decide)).toEqual([]);
    expect(decide).not.toHaveBeenCalled();
    expect(await repo.findById('b')).toMatchObject({ status: 'running' });
    expect(await leaseRows()).toHaveLength(1);

    const recovered = await repo.recoverExpired('2026-12-25T10:06:00.000Z', decide);
    expect(recovered.map((job) => job.id)).toEqual(['b']);
    expect(recovered[0]).toMatchObject({
      id: 'b',
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      nextAttemptAt: '2026-12-25T10:07:00.000Z',
      lastError: 'lease_expired',
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(decide).toHaveBeenCalledTimes(1);
    expect((await repo.findById('b'))?.status).toBe('deferred');
    expect((await repo.findById('a'))?.status).toBe('done');
    expect(await leaseRows()).toEqual([]);
  });
});

describe('KnexTranslationJobsRepository nextDueAt', () => {
  it('returns the earliest queued/deferred attempt or running lease expiry, and null when idle', async () => {
    expect(await repo.nextDueAt()).toBeNull();

    await repo.enqueue({
      id: 'a',
      path: '/animes/a.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:00:00.000Z',
    });
    await repo.enqueue({
      id: 'b',
      path: '/animes/b.mkv',
      fingerprint: '1:1',
      at: '2026-12-25T10:02:00.000Z',
    });
    expect(await repo.nextDueAt()).toBe('2026-12-25T10:00:00.000Z');

    const first = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
    expect(first?.job.id).toBe('a');
    expect(await repo.nextDueAt()).toBe('2026-12-25T10:02:00.000Z');

    await repo.complete('a', first!.leaseToken, {
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      nextAttemptAt: '2026-12-25T10:07:00.000Z',
    });
    expect(await repo.nextDueAt()).toBe('2026-12-25T10:02:00.000Z');

    const second = await repo.claimDue('owner-1', '2026-12-25T10:02:00.000Z', 300_000);
    expect(second?.job.id).toBe('b');
    expect(await repo.nextDueAt()).toBe('2026-12-25T10:07:00.000Z');
    await repo.complete('b', second!.leaseToken, { status: 'done', reason: null });
    expect(await repo.nextDueAt()).toBe('2026-12-25T10:07:00.000Z');

    const third = await repo.claimDue('owner-1', '2026-12-25T10:07:00.000Z', 300_000);
    expect(third?.job.id).toBe('a');
    expect(await repo.nextDueAt()).toBe('2026-12-25T10:12:00.000Z');
    await repo.complete('a', third!.leaseToken, { status: 'done', reason: null });
    expect(await repo.nextDueAt()).toBeNull();
  });
});
