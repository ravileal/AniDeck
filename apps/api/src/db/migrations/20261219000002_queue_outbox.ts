import type { Knex } from 'knex';

/**
 * Spec 59: durable outbox dedicated to `download.queued`.
 *
 * Additive table: one frozen event per queue row, keyed by the queue item/download id. The row is
 * written in the same SQLite transaction as the queue row and drains through retry/backoff until
 * the hub acknowledges a numeric event id or the attempts are exhausted. `down()` drops only this
 * table; existing queue rows and transitions are untouched.
 */
const TABLE = 'queue_outbox';
const QUEUE_ITEMS = 'queue_items';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, (table) => {
    table.text('id').primary();
    table
      .text('queue_item_id')
      .notNullable()
      .references('id')
      .inTable(QUEUE_ITEMS)
      .onDelete('CASCADE');
    table.text('topic').notNullable().defaultTo('download.queued');
    table.text('idempotency_key').notNullable().unique();
    table.text('payload').notNullable();
    table.text('state').notNullable().defaultTo('pending');
    table.text('origin').notNullable().defaultTo('grab');
    table.integer('attempts').notNullable().defaultTo(0);
    table.integer('last_status');
    table.text('last_error');
    table.text('next_attempt_at').notNullable();
    table.integer('hub_event_id');
    table.text('created_at').notNullable();
    table.text('updated_at').notNullable();
    table.text('delivered_at');
    table.index(['state', 'next_attempt_at'], 'queue_outbox_state_next_attempt_at_index');
    table.index(['queue_item_id'], 'queue_outbox_queue_item_id_index');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
