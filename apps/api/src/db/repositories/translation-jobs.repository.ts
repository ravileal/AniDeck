import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { nowIso } from '../codec.js';
import type { TranslationJobsRepository } from '../ports.js';
import {
  isTerminalTranslationStatus,
  mapTranslationJob,
  newTranslationJobRow,
  resetTranslationJobFields,
  sameFingerprintFields,
  translationResultFields,
} from '../rows.js';
import type { TranslationJobFields, TranslationJobRow } from '../rows.js';
import type {
  ClaimedTranslationJob,
  EnqueueTranslationJob,
  TranslationJob,
  TranslationJobResult,
} from '../types.js';

const JOBS = 'translation_jobs';
const LEASE = 'translation_lease';
const LEASE_NAME = 'translator';

const rowsOf = (result: unknown): unknown[] => {
  if (Array.isArray(result)) return result;
  if (typeof result === 'object' && result !== null) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows;
  }
  return [];
};

const acquireLease = async (
  trx: Knex.Transaction,
  owner: string,
  expiresAt: string,
  now: string,
): Promise<boolean> => {
  const result = await trx.raw(
    `insert into ${LEASE} (name, owner, expires_at) values (?, ?, ?)
     on conflict(name) do update set owner = excluded.owner, expires_at = excluded.expires_at
     where ${LEASE}.expires_at <= ?
     returning name`,
    [LEASE_NAME, owner, expiresAt, now],
  );
  return rowsOf(result).length > 0;
};

/**
 * knex implementation of `TranslationJobsRepository` (Task 1). Pure class, no Nest imports;
 * every state transition runs in one SQLite transaction and `enqueue` is the single writer.
 */
export class KnexTranslationJobsRepository implements TranslationJobsRepository {
  constructor(private readonly db: Knex) {}

  async enqueue(input: EnqueueTranslationJob): Promise<{
    job: TranslationJob;
    created: boolean;
    reset: boolean;
  }> {
    return this.db.transaction((trx) => this.enqueueIn(trx, input));
  }

  private async enqueueIn(
    trx: Knex.Transaction,
    input: EnqueueTranslationJob,
  ): Promise<{ job: TranslationJob; created: boolean; reset: boolean }> {
    const existing = await trx<TranslationJobRow>(JOBS).where('path', input.path).first();
    if (existing === undefined) {
      const row = newTranslationJobRow(input);
      await trx(JOBS).insert(row);
      return { job: mapTranslationJob(row), created: true, reset: true };
    }
    if (existing.fingerprint !== input.fingerprint) {
      const fields = resetTranslationJobFields(input.fingerprint, input.at);
      await trx(JOBS).where('id', existing.id).update(fields);
      if (existing.status === 'running' && existing.lease_expires_at !== null) {
        // Only the lease of this run: an expired row may already have been taken over by another
        // run whose live lease has a later expiry and must survive this reset.
        await trx(LEASE).where({ name: LEASE_NAME, expires_at: existing.lease_expires_at }).del();
      }
      return { job: mapTranslationJob({ ...existing, ...fields }), created: false, reset: true };
    }
    const fields = sameFingerprintFields(existing, input.at);
    if (fields === null) {
      return { job: mapTranslationJob(existing), created: false, reset: false };
    }
    await trx(JOBS).where('id', existing.id).update(fields);
    return { job: mapTranslationJob({ ...existing, ...fields }), created: false, reset: false };
  }

  async requestAgain(
    path: string,
    fingerprint: string,
    at: string,
  ): Promise<TranslationJob | null> {
    const existing = await this.findByPath(path);
    if (existing === null) return null;
    if (existing.fingerprint === fingerprint && isTerminalTranslationStatus(existing.status)) {
      return null;
    }
    const result = await this.enqueue({ id: existing.id, path, fingerprint, at });
    return result.job;
  }

  async claimDue(
    owner: string,
    now: string,
    leaseTtlMs: number,
  ): Promise<ClaimedTranslationJob | null> {
    const expiresAt = new Date(Date.parse(now) + leaseTtlMs).toISOString();
    return this.db.transaction(async (trx) => {
      if (!(await acquireLease(trx, owner, expiresAt, now))) return null;
      const row = await trx<TranslationJobRow>(JOBS)
        .whereIn('status', ['queued', 'deferred'])
        .where('next_attempt_at', '<=', now)
        .orderBy([
          { column: 'priority', order: 'desc' },
          { column: 'next_attempt_at', order: 'asc' },
          { column: 'created_at', order: 'asc' },
          { column: 'path', order: 'asc' },
        ])
        .first();
      if (row === undefined) {
        await trx(LEASE).where({ name: LEASE_NAME, owner }).del();
        return null;
      }
      const leaseToken = randomUUID();
      const fields: TranslationJobFields = {
        status: 'running',
        lease_token: leaseToken,
        lease_expires_at: expiresAt,
        updated_at: now,
      };
      await trx(JOBS).where('id', row.id).update(fields);
      return { job: mapTranslationJob({ ...row, ...fields }), leaseToken };
    });
  }

  async renewLease(name: string, owner: string, expiresAt: string): Promise<boolean> {
    return this.db.transaction(async (trx) => {
      const lease = await trx(LEASE).where({ name, owner }).first<{ expires_at: string }>();
      if (lease === undefined) return false;
      await trx(LEASE).where({ name, owner }).update({ expires_at: expiresAt });
      // Match the job by the lease expiry it was claimed/renewed with, never every running row:
      // under an expired-lease overlap an older stale job keeps its old expiry and must stay due
      // for `recoverExpired`/`nextDueAt`.
      await trx(JOBS)
        .where({ status: 'running', lease_expires_at: lease.expires_at })
        .update({ lease_expires_at: expiresAt });
      return true;
    });
  }

  async releaseLease(name: string, owner: string): Promise<void> {
    await this.db(LEASE).where({ name, owner }).del();
  }

  async complete(
    jobId: string,
    leaseToken: string,
    update: TranslationJobResult,
  ): Promise<TranslationJob | null> {
    return this.db.transaction(async (trx) => {
      const row = await trx<TranslationJobRow>(JOBS)
        .where({ id: jobId, status: 'running', lease_token: leaseToken })
        .first();
      if (row === undefined) return null;
      const fields = translationResultFields(row, update, nowIso());
      const updated = await trx(JOBS)
        .where({ id: jobId, status: 'running', lease_token: leaseToken })
        .update(fields);
      if (updated === 0) return null;
      // Scope the release to the lease expiry of this run: a late callback for a stale job must
      // not delete the live lease a newer run acquired after the old one expired.
      await trx(LEASE).where({ name: LEASE_NAME, expires_at: row.lease_expires_at }).del();
      return mapTranslationJob({ ...row, ...fields });
    });
  }

  async recoverExpired(
    now: string,
    decide: (job: TranslationJob) => TranslationJobResult,
  ): Promise<TranslationJob[]> {
    return this.db.transaction(async (trx) => {
      const rows = await trx<TranslationJobRow>(JOBS)
        .where('status', 'running')
        .whereNotNull('lease_expires_at')
        .where('lease_expires_at', '<=', now)
        .orderBy('created_at', 'asc')
        .orderBy('path', 'asc');
      const recovered: TranslationJob[] = [];
      for (const row of rows) {
        const fields = translationResultFields(row, decide(mapTranslationJob(row)), now);
        await trx(JOBS).where('id', row.id).update(fields);
        recovered.push(mapTranslationJob({ ...row, ...fields }));
      }
      await trx(LEASE).where('name', LEASE_NAME).where('expires_at', '<=', now).del();
      return recovered;
    });
  }

  async findById(id: string): Promise<TranslationJob | null> {
    const row = await this.db<TranslationJobRow>(JOBS).where('id', id).first();
    return row === undefined ? null : mapTranslationJob(row);
  }

  async findByPath(path: string): Promise<TranslationJob | null> {
    const row = await this.db<TranslationJobRow>(JOBS).where('path', path).first();
    return row === undefined ? null : mapTranslationJob(row);
  }

  async nextDueAt(): Promise<string | null> {
    const result = await this.db.raw(
      `select min(next_attempt_at) as at from ${JOBS} where status in ('queued', 'deferred')
       union all
       select min(lease_expires_at) as at from ${JOBS} where status = 'running'`,
    );
    const candidates = rowsOf(result)
      .map((row) => (typeof row === 'object' && row !== null ? (row as { at?: unknown }).at : null))
      .filter((at): at is string => typeof at === 'string' && at.length > 0)
      .sort();
    return candidates[0] ?? null;
  }
}
