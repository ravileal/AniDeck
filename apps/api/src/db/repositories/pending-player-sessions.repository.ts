import type { Knex } from 'knex';
import { nowIso } from '../codec.js';
import type { PendingPlayerSession, PendingPlayerSessionsRepository } from '../ports.js';

const TABLE = 'player_pending_sessions';

interface PendingPlayerSessionRow {
  ref: string;
  attempts: number;
}

/** knex implementation of the pending player stops (S71); pure class, no Nest imports. */
export class KnexPendingPlayerSessionsRepository implements PendingPlayerSessionsRepository {
  constructor(private readonly db: Knex) {}

  async listPendingPlayerSessions(): Promise<PendingPlayerSession[]> {
    const rows = await this.db<PendingPlayerSessionRow>(TABLE).orderBy('created_at', 'asc');
    return rows.map((row) => ({ ref: row.ref, attempts: row.attempts }));
  }

  async upsertPendingPlayerSession(ref: string, attempts: number): Promise<void> {
    await this.db(TABLE)
      .insert({ ref, attempts, created_at: nowIso() })
      .onConflict(['ref'])
      .merge(['attempts']);
  }

  async deletePendingPlayerSession(ref: string): Promise<void> {
    await this.db(TABLE).where('ref', ref).del();
  }
}
