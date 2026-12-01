import { mapQueueTransition } from '../../rows.js';
import type { QueueTransitionRow } from '../../rows.js';
import type { QueueTransition } from '../../types.js';
import { TRANSITIONS } from './queue-schema.js';
import { QueueStore } from './queue-store.js';

/** `queue_item_transitions`: the append-only history every state change writes (plan §4). */
export class QueueTransitionStore extends QueueStore {
  async listTransitions(id: string): Promise<QueueTransition[]> {
    const rows = await this.db<QueueTransitionRow>(TRANSITIONS)
      .where('queue_item_id', id)
      .orderBy('id', 'asc');
    return rows.map(mapQueueTransition);
  }

  async listTransitionsFor(ids: string[]): Promise<Map<string, QueueTransition[]>> {
    const grouped = new Map<string, QueueTransition[]>();
    // `whereIn` with an empty list would still issue a query; callers expect none (T9.12).
    if (ids.length === 0) return grouped;

    const rows = await this.db<QueueTransitionRow>(TRANSITIONS)
      .whereIn('queue_item_id', ids)
      .orderBy('id', 'asc');
    for (const row of rows) {
      const list = grouped.get(row.queue_item_id);
      if (list === undefined) grouped.set(row.queue_item_id, [mapQueueTransition(row)]);
      else list.push(mapQueueTransition(row));
    }
    return grouped;
  }
}
