import type { Knex } from 'knex';
import { readCount, toBooleanFlag } from '../codec.js';
import type { EpisodeRepository } from '../ports.js';
import { mapEpisode, mapEpisodeFile } from '../rows.js';
import { episodeFileRow } from '../rows/episode-file.row.js';
import type { EpisodeFileRow, EpisodeRow } from '../rows.js';
import type {
  Episode,
  EpisodeFile,
  EpisodeFilePlayback,
  EpisodeFilter,
  NewEpisode,
  NewEpisodeFile,
} from '../types.js';

const EPISODES = 'episodes';
const FILES = 'episode_files';
const PROGRESS = 'episode_progress';

/**
 * knex implementation of `EpisodeRepository`: files are fetched in a second `whereIn` query and
 * attached in TypeScript instead of a join, which keeps row decoding trivial and avoids a cartesian
 * fan-out when more file columns appear. `onConflict(...).ignore()` keeps `createMany` idempotent
 * without SQLite-only JSON/SQL.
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
    await this.db(FILES).insert(episodeFileRow(input)).onConflict(['episode_id']).merge();
    return this.readBackFile(input.episodeId);
  }

  /**
   * The scan's write (T91): `true` when this call created the row, `false` when the episode already
   * had a file. `onConflict(...).ignore()` is the guarantee: SQLite drops the insert, so a row the
   * importer wrote while the scan walked is never overwritten.
   */
  async saveFileIfAbsent(input: NewEpisodeFile): Promise<boolean> {
    if ((await this.findFile(input.episodeId)) !== null) return false;
    await this.db(FILES).insert(episodeFileRow(input)).onConflict(['episode_id']).ignore();
    return true;
  }

  private async readBackFile(episodeId: number): Promise<EpisodeFile> {
    const saved = await this.findFile(episodeId);
    if (!saved) throw new Error('episode file save succeeded but the row cannot be read back');
    return saved;
  }

  async findFile(episodeId: number): Promise<EpisodeFile | null> {
    const row = await this.db<EpisodeFileRow>(FILES).where('episode_id', episodeId).first();
    return row ? mapEpisodeFile(row) : null;
  }

  async findFileByPath(path: string): Promise<EpisodeFile | null> {
    const row = await this.db<EpisodeFileRow>(FILES).where('path', path).first();
    return row ? mapEpisodeFile(row) : null;
  }

  /**
   * Persists one file's playback verdict/identity (spec 58). `null` resets to unverified; the
   * file row, its `episodes.has_file` and the bytes on disk are never touched here.
   */
  async saveFilePlaybackByPath(
    path: string,
    playback: EpisodeFilePlayback | null,
  ): Promise<number> {
    const updated = await this.db(FILES)
      .where('path', path)
      .update({
        playback_state: playback?.state ?? 'unverified',
        playback_reason: playback?.reason ?? null,
        playback_path: playback?.path ?? null,
        playback_size: playback?.size ?? null,
        playback_mtime: playback?.mtimeMs ?? null,
      });
    return updated;
  }

  async clearFilePlaybackByPaths(paths: readonly string[]): Promise<number> {
    if (paths.length === 0) return 0;
    return this.db(FILES).whereIn('path', paths).update({
      playback_state: 'unverified',
      playback_reason: null,
      playback_path: null,
      playback_size: null,
      playback_mtime: null,
    });
  }

  /**
   * The DELETE of an episode's library file (T20.1) as one transaction (T47, T52, lane
   * api-episode-lifecycle): the `episode_progress` row goes (nothing to resume, and a re-import
   * must start from zero), the `episode_files` row goes, and `episodes.has_file` returns to 0 with
   * `episodes.watched` reset. The owner's contract is "all data of the EP": a deleted file cannot
   * stay marked watched, or the next download would be born already ✓. Two separate statements
   * left a window where the row claimed a file (or had no file row while `has_file` still said 1)
   * after an error in the second one. T52 measured the cost of leaving the progress row out: the
   * watched time survived the delete and came back on the next import.
   *
   * `true` when a file row was deleted; the progress row is dropped either way.
   */
  async removeFile(episodeId: number, options: { clearWatched?: boolean } = {}): Promise<boolean> {
    return this.db.transaction(async (trx) => {
      await trx(PROGRESS).where('episode_id', episodeId).del();
      const deleted = await trx(FILES).where('episode_id', episodeId).del();
      const row = options.clearWatched ? { has_file: 0, watched: 0 } : { has_file: 0 };
      await trx(EPISODES).where('id', episodeId).update(row);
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
