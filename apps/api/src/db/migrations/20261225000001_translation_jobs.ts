import type { Knex } from 'knex';

/**
 * Translation control plane (Task 1): persistent translation jobs and the single DB-backed
 * `translator` lease that serializes batch work across API replicas.
 *
 * Additive tables: `translation_jobs` is one row per library path (unique fingerprint), and
 * `translation_lease` holds the owner and expiry of the one running batch slot. `down()` drops
 * the indexes and both tables in reverse order.
 */
const JOBS = 'translation_jobs';
const LEASE = 'translation_lease';
const PATH_INDEX = 'translation_jobs_path_unique';
const DUE_INDEX = 'translation_jobs_due';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    create table ${JOBS} (
      id text primary key,
      path text not null,
      fingerprint text not null,
      status text not null check (status in ('queued','running','done','skipped','deferred','failed')),
      reason text,
      attempts integer not null default 0,
      defer_count integer not null default 0,
      priority integer not null default 0,
      next_attempt_at text not null,
      lease_token text,
      lease_expires_at text,
      last_error text,
      created_at text not null,
      updated_at text not null
    )
  `);
  await knex.raw(`create unique index ${PATH_INDEX} on ${JOBS}(path)`);
  await knex.raw(`create index ${DUE_INDEX} on ${JOBS}(status, next_attempt_at, priority desc)`);
  await knex.raw(`
    create table ${LEASE} (
      name text primary key,
      owner text not null,
      expires_at text not null
    )
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`drop table if exists ${LEASE}`);
  await knex.raw(`drop index if exists ${DUE_INDEX}`);
  await knex.raw(`drop index if exists ${PATH_INDEX}`);
  await knex.raw(`drop table if exists ${JOBS}`);
}
