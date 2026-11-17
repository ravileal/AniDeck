import type { Knex } from 'knex';
import { nowIso, readCount, toBooleanFlag } from '../codec.js';
import type { EpisodeRepository } from '../ports.js';
import { mapEpisode, mapEpisodeFile } from '../rows.js';
import type { EpisodeFileRow, EpisodeRow } from '../rows.js';
import type { Episode, EpisodeFile, EpisodeFilter, NewEpisode, NewEpisodeFile } from '../types.js';

const EPISODES = 'episodes';
const FILES = 'episode_files';
const PROGRESS = 'episode_progress';

/**
 * knex implementation of `EpisodeRepository`.
 *
 * Files are fetched in a second `whereIn` query and attached in TypeScript instead of a join: it
 * keeps the row decoding trivial and avoids a cartesian fan-out when more file columns appear.
 * SQLite's `onConflict(...).ignore()` keeps `createMany` idempotent without SQLite-only JSON/SQL.
 */
export class KnexEpisodeRepository implements EpisodeRepository {
  constructor(private readonly db: Knex) {}

  async listBySeries(seriesId: number, filter: EpisodeFilter = {}): Promise<Episode[]> {
    const query = this.db<EpisodeRow>(EPISODES).where('series_id', seriesId);
    if (typeof filter.season === 'number') query.where('season', filter.season);
    if (typeof filter.monitored === 'boolean') {
      query.where('monitored', filter.monitored ? 1 : 0);
    }
    const rows = await query.orderBy([
      { column: 'season', order: 'asc' },
      { column: 'number', order: 'asc' },
    ]);
    const files = await this.filesFor(rows.map((row) => row.id));
    return rows.map((row) => mapEpisode(row, files.get(row.id) ?? null));
  }

  async findById(id: number): Promise<Episode | null> {
    const row = await this.db<EpisodeRow>(EPISODES).where('id', id).first();
    if (!row) return null;
    const files = await this.filesFor([row.id]);
    return mapEpisode(row, files.get(row.id) ?? null);
  }

  async createMany(seriesId: number, episodes: NewEpisode[]): Promise<Episode[]> {
    if (episodes.length === 0) return [];

    await this.db.transaction(async (trx) => {
      for (const episode of episodes) {
        await trx(EPISODES)
          .insert({
            series_id: seriesId,
            season: episode.season ?? 1,
            number: episode.number,
            title: episode.title ?? null,
            air_date: episode.airDate ?? null,
            monitored: toBooleanFlag(episode.monitored, true),
            has_file: 0,
          })
          .onConflict(['series_id', 'season', 'number'])
          .ignore();
      }
    });

    const wanted = new Set(episodes.map((episode) => `${episode.season ?? 1}:${episode.number}`));
    const all = await this.listBySeries(seriesId);
    return all.filter((episode) => wanted.has(`${episode.season}:${episode.number}`));
  }

  async setMonitored(id: number, monitored: boolean): Promise<Episode | null> {
    const updated = await this.db(EPISODES)
      .where('id', id)
      .update({ monitored: toBooleanFlag(monitored, true) });
    if (updated === 0) return null;
    return this.findById(id);
  }

  async setHasFile(id: number, hasFile: boolean): Promise<Episode | null> {
    const updated = await this.db(EPISODES)
      .where('id', id)
      .update({ has_file: toBooleanFlag(hasFile, false) });
    if (updated === 0) return null;
    return this.findById(id);
  }

  /**
   * The user's own watched marker (T45). Unmarking clears the playback progress in the same
   * transaction: the derived verdict would otherwise keep the episode watched and the click would
   * look like it did nothing.
   */
  async setWatched(id: number, watched: boolean): Promise<Episode | null> {
    const updated = await this.db.transaction(async (trx) => {
      const count = await trx(EPISODES)
        .where('id', id)
        .update({ watched: toBooleanFlag(watched, false) });
      if (count > 0 && !watched) {
        await trx(PROGRESS).where('episode_id', id).del();
      }
      return count;
    });
    if (updated === 0) return null;
    return this.findById(id);
  }

  async saveFile(input: NewEpisodeFile): Promise<EpisodeFile> {
    const row = {
      episode_id: input.episodeId,
      path: input.path,
      source_path: input.sourcePath ?? null,
      method: input.method ?? null,
      size: input.size,
      quality: input.quality ?? null,
      release_group: input.releaseGroup ?? null,
      imported_at: input.importedAt ?? nowIso(),
    };
    await this.db(FILES)
      .insert(row)
      .onConflict(['episode_id'])
      .merge(['path', 'source_path', 'method', 'size', 'quality', 'release_group', 'imported_at']);

    const saved = await this.findFile(input.episodeId);
    if (!saved) throw new Error('episode file save succeeded but the row cannot be read back');
    return saved;
  }

  async findFile(episodeId: number): Promise<EpisodeFile | null> {
    const row = await this.db<EpisodeFileRow>(FILES).where('episode_id', episodeId).first();
    return row ? mapEpisodeFile(row) : null;
  }

  /**
   * The DELETE of an episode's library file (T20.1) as one write (T47, completed by T52).
   *
   * Three facts describe the same thing — "this episode has no file" — and all three are written
   * here or nowhere: the `episode_progress` row goes (there is nothing to resume, and a later
   * re-import must start from zero instead of inheriting the position of a file that no longer
   * exists), the `episode_files` row goes, and `episodes.has_file` returns to 0.
   *
   * Two separate statements left a window where the row said "has a file" (or "no file row" while
   * `has_file` still said 1) after an error in the second one — the database claiming a file that
   * the user just removed. Both facts are one fact, so they commit or roll back together.
   *
   * T52 measured the cost of leaving the progress row out of this transaction: the watched time
   * (and the derived ✓) survived the delete, came back on the next import, and made the screen
   * claim an episode the user had just cleared. `episodes.watched` is deliberately **not** cleared:
   * it is the user's own marker, a fact about the episode and not about the file (T45).
   *
   * `true` when a file row was deleted; the progress row is dropped either way, because a timing
   * without a file is exactly the stale state this method exists to prevent.
   */
  async removeFile(episodeId: number): Promise<boolean> {
    return this.db.transaction(async (trx) => {
      await trx(PROGRESS).where('episode_id', episodeId).del();
      const deleted = await trx(FILES).where('episode_id', episodeId).del();
      await trx(EPISODES).where('id', episodeId).update({ has_file: 0 });
      return deleted > 0;
    });
  }

  async countBySeries(seriesId: number): Promise<number> {
    return readCount(await this.db(EPISODES).where('series_id', seriesId).count({ total: '*' }));
  }

  private async filesFor(episodeIds: number[]): Promise<Map<number, EpisodeFile>> {
    if (episodeIds.length === 0) return new Map();
    const rows = await this.db<EpisodeFileRow>(FILES).whereIn('episode_id', episodeIds);
    return new Map(rows.map((row) => [row.episode_id, mapEpisodeFile(row)]));
  }
}
