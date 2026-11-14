import type { Knex } from 'knex';
import { nowIso } from '../codec.js';
import type { EpisodeProgressRepository } from '../ports.js';
import { mapEpisodeProgress } from '../rows.js';
import type { EpisodeProgressRow } from '../rows.js';
import type { EpisodeProgress, NewEpisodeProgress } from '../types.js';

const TABLE = 'episode_progress';

/**
 * knex implementation of `EpisodeProgressRepository` (T37 F5); pure class, no Nest imports.
 *
 * One row per episode, so the player's 15-second report is an upsert keyed by `episode_id` — a
 * rewatch rewrites the position instead of growing a history nobody reads. `listBySeries` joins
 * `episodes` because the table has no `series_id` of its own: duplicating it would let the two
 * disagree the day an episode moved season.
 */
export class KnexEpisodeProgressRepository implements EpisodeProgressRepository {
  constructor(private readonly db: Knex) {}

  async find(episodeId: number): Promise<EpisodeProgress | null> {
    const row = await this.db<EpisodeProgressRow>(TABLE).where('episode_id', episodeId).first();
    return row ? mapEpisodeProgress(row) : null;
  }

  async listBySeries(seriesId: number): Promise<Map<number, EpisodeProgress>> {
    const rows = await this.db<EpisodeProgressRow>(`${TABLE} as progress`)
      .join('episodes as episodes', 'episodes.id', 'progress.episode_id')
      .where('episodes.series_id', seriesId)
      .select('progress.*');
    return new Map(rows.map((row) => [row.episode_id, mapEpisodeProgress(row)]));
  }

  async upsert(input: NewEpisodeProgress): Promise<EpisodeProgress> {
    const row = {
      episode_id: input.episodeId,
      position_seconds: input.positionSeconds,
      duration_seconds: input.durationSeconds,
      updated_at: input.updatedAt ?? nowIso(),
    };
    await this.db(TABLE)
      .insert(row)
      .onConflict(['episode_id'])
      .merge(['position_seconds', 'duration_seconds', 'updated_at']);

    const saved = await this.find(input.episodeId);
    if (saved === null)
      throw new Error('episode progress upsert succeeded but cannot be read back');
    return saved;
  }
}
