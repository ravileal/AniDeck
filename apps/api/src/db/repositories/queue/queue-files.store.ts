import { basename } from 'node:path';
import type { ImportedFileEpisode, QueueFileInfo, QueueItem } from '../../types.js';
import type { ImportedFileRow } from './queue-schema.js';
import { EPISODES, FILES, toImportedFileEpisode } from './queue-schema.js';
import { QueueStore } from './queue-store.js';

/** The imported library files of a queue row (T26.1): what the queue screen lists under a row. */
export class QueueFileStore extends QueueStore {
  /**
   * The imported library files of every row of one list read (T26.1).
   *
   * One query for the whole list, scoped to the `(series_id, season)` pairs the rows name — the
   * episode numbers are matched in TypeScript against each row's own `episodes`, because two rows of
   * one season may cover different numbers and a SQL list of every number would fan out. The queue
   * list is polled every 3 s, so this is the difference between one round trip and N.
   */
  async listImportedFiles(
    items: readonly Pick<QueueItem, 'id' | 'seriesId' | 'season' | 'episodes'>[],
  ): Promise<Map<string, QueueFileInfo[]>> {
    const grouped = new Map<string, QueueFileInfo[]>();
    if (items.length === 0) return grouped;

    const pairs = new Map<string, { seriesId: number; season: number }>();
    for (const item of items) {
      pairs.set(`${item.seriesId}:${item.season}`, {
        seriesId: item.seriesId,
        season: item.season,
      });
    }

    const rows = await this.db<ImportedFileRow>(FILES)
      .innerJoin(EPISODES, `${EPISODES}.id`, `${FILES}.episode_id`)
      .select(
        `${EPISODES}.series_id as series_id`,
        `${EPISODES}.season as season`,
        `${EPISODES}.number as number`,
        `${FILES}.path as path`,
        `${FILES}.size as size`,
      )
      .where((builder) => {
        for (const pair of pairs.values()) {
          builder.orWhere({
            [`${EPISODES}.series_id`]: pair.seriesId,
            [`${EPISODES}.season`]: pair.season,
          });
        }
      });

    const byEpisode = new Map<string, QueueFileInfo>();
    for (const row of rows) {
      byEpisode.set(`${row.series_id}:${row.season}:${row.number}`, {
        episode: row.number,
        path: row.path,
        size: Number(row.size),
      });
    }

    for (const item of items) {
      const files: QueueFileInfo[] = [];
      const episodes = [...new Set(item.episodes)].sort((left, right) => left - right);
      for (const episode of episodes) {
        const file = byEpisode.get(`${item.seriesId}:${item.season}:${episode}`);
        if (file !== undefined) files.push(file);
      }
      if (files.length > 0) grouped.set(item.id, files);
    }
    return grouped;
  }

  /**
   * The episode an imported library file belongs to (T26.1).
   *
   * The exact path is the tracker's own row and wins. The basename fallback exists because the
   * translator may report the file under a different mount (`/animes/...`) than the library path
   * the importer stored; matching the name is the only common key then. The fallback is verified in
   * TypeScript instead of trusting `LIKE`: a basename carrying `%` or `_` must still match itself.
   */
  async findEpisodeByFile(file: string): Promise<ImportedFileEpisode | null> {
    const wanted = file.trim();
    if (wanted === '') return null;

    const exact = await this.db<ImportedFileRow>(FILES)
      .innerJoin(EPISODES, `${EPISODES}.id`, `${FILES}.episode_id`)
      .select(
        `${EPISODES}.series_id as series_id`,
        `${EPISODES}.season as season`,
        `${EPISODES}.number as number`,
        `${FILES}.path as path`,
      )
      .where(`${FILES}.path`, wanted)
      .first();
    if (exact !== undefined) return toImportedFileEpisode(exact);

    const name = basename(wanted);
    if (name === '') return null;

    const candidates = await this.db<ImportedFileRow>(FILES)
      .innerJoin(EPISODES, `${EPISODES}.id`, `${FILES}.episode_id`)
      .select(
        `${EPISODES}.series_id as series_id`,
        `${EPISODES}.season as season`,
        `${EPISODES}.number as number`,
        `${FILES}.path as path`,
      )
      .where(`${FILES}.path`, 'like', `%${name}`)
      .orderBy([
        { column: `${EPISODES}.series_id` },
        { column: `${EPISODES}.season` },
        { column: `${EPISODES}.number` },
      ]);
    const match = candidates.find((row) => basename(row.path) === name);
    return match === undefined ? null : toImportedFileEpisode(match);
  }
}
