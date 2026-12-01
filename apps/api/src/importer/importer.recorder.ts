import type { Logger } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import type { EpisodeRepository, QueueRepository } from '../db/ports.js';
import type { Episode, ParsedReleaseData, QueueItem, Release, Series } from '../db/types.js';
import type { PlacedFile } from './copy.js';
import { ImportFailure, IMPORT_ERRORS } from './importer.errors.js';
import type { ImportPlan } from './map.types.js';

/**
 * The persistence half of an import (T6.2, T47, T52): one `episode_files` row per placed file, the
 * `has_file` flip, the removal-stamp cleanup and the `media.imported` event.
 *
 * It is deliberately separate from the placement: the bytes are on disk before this runs, so a
 * failure here is a database fact, not a copy problem, and the publisher is best-effort by
 * contract — the DB is already durable, and a hub outage must not fail the import.
 */

/** `media.imported` payload from docs/contracts.md §Hub event payloads. */
export interface MediaImportedPayload {
  event: 'Download';
  title: string;
  series_id: number;
  season: number;
  episodes: number[];
  path: string;
  download_id: string;
}

/**
 * A library file this import produced, kept together with the episode it belongs to so the
 * `media.imported` event can name the exact episode instead of guessing from `paths[0]`.
 */
export interface ImportedFile {
  readonly path: string;
  readonly episodeNumber: number;
}

export interface ImportRecorderDeps {
  readonly episodes: EpisodeRepository;
  /** T52: the removal stamp of the rows that imported this episode; absent means no stamp. */
  readonly queue: QueueRepository | null;
  readonly publisher: EventPublisherPort;
  readonly logger: Logger;
}

export class ImportRecorder {
  constructor(private readonly deps: ImportRecorderDeps) {}

  /**
   * Writes one `episode_files` row and flips `has_file` per placed/skipped episode. An episode the
   * metadata sync never materialised is created on the spot by its number, so an import can never
   * silently drop a file for lack of a row. Returns each file with its episode number so the
   * publisher can emit one event per file.
   */
  async persist(
    item: QueueItem,
    placed: readonly PlacedFile[],
    plan: ImportPlan,
    release: Release | null,
  ): Promise<ImportedFile[]> {
    const known = new Map<number, Episode>();
    for (const episode of await this.deps.episodes.listBySeries(item.seriesId, {
      season: item.season,
    })) {
      known.set(episode.number, episode);
    }

    const quality = textOf(release?.parsed, 'resolution');
    const releaseGroup = textOf(release?.parsed, 'group');
    const imported: ImportedFile[] = [];

    for (const file of placed) {
      let episode = known.get(file.episodeNumber);
      if (episode === undefined) {
        const [created] = await this.deps.episodes.createMany(item.seriesId, [
          {
            season: item.season,
            number: file.episodeNumber,
            title: plan.episodes.find((planned) => planned.episodeNumber === file.episodeNumber)
              ?.title,
          },
        ]);
        if (created === undefined) throw new ImportFailure(IMPORT_ERRORS.episodeMissing);
        episode = created;
        known.set(episode.number, episode);
      }

      await this.deps.episodes.saveFile({
        episodeId: episode.id,
        path: file.targetPath,
        // The torrent's own name for this file: `file.removed` needs it to unselect exactly one file
        // inside the pack, because the library path is a renamed copy (T25.3).
        sourcePath: file.sourcePath,
        // `copy`/`hardlink` here, `none` for an in-place import: the placement is a fact the library
        // scan has to state the same way, so both writers use the same column (T36 scan).
        method: file.method,
        size: file.size,
        quality,
        releaseGroup,
      });
      await this.deps.episodes.setHasFile(episode.id, true);
      // T52: the episode has a file again, so the removal stamp of the rows that imported it is no
      // longer true — kept, it would keep the re-imported file refused as if it were deleted.
      await this.clearRemovalStamp(item, file.episodeNumber);
      imported.push({ path: file.targetPath, episodeNumber: file.episodeNumber });
    }

    return imported;
  }

  /**
   * One `media.imported` per placed file, in episode order, each carrying that file's own `path`
   * and a single-episode `episodes` array: a subscriber that only reads one `path` (the media-stack
   * translator) must receive every file of a pack, not just the first. The idempotency key carries
   * the episode number for the same reason — a shared key would make the hub drop all but one.
   */
  async publish(series: Series, item: QueueItem, imported: readonly ImportedFile[]): Promise<void> {
    const ordered = [...imported].sort((left, right) => left.episodeNumber - right.episodeNumber);

    for (const file of ordered) {
      const payload: MediaImportedPayload = {
        event: 'Download',
        title: series.titleRomaji,
        series_id: series.id,
        season: item.season,
        episodes: [file.episodeNumber],
        path: file.path,
        download_id: item.id,
      };

      try {
        await this.deps.publisher.publish('media.imported', payload, {
          idempotencyKey: `import:${item.id}:${file.episodeNumber}`,
        });
      } catch (error) {
        // One failed file must not swallow the rest of the pack.
        const message = error instanceof Error ? error.message : String(error);
        this.deps.logger.error(
          `could not publish media.imported for ${item.id} episode ${file.episodeNumber}: ${message}`,
        );
      }
    }
  }

  /**
   * Clears the "file removed" stamp this episode carried (T52), best effort.
   *
   * The stamp is what makes the playback refuse the player's finished torrent of an episode whose
   * library file was deleted. Once the file is back the statement is false, so the rows of the series
   * are rewritten here. A failure only costs a log line: the bytes are placed and the rows written,
   * and the next import clears the stamp again.
   */
  private async clearRemovalStamp(item: QueueItem, episodeNumber: number): Promise<void> {
    if (this.deps.queue === null) return;
    try {
      const cleared = await this.deps.queue.clearEpisodeRemoved(
        item.seriesId,
        item.season,
        episodeNumber,
      );
      if (cleared > 0) {
        this.deps.logger.log(
          `episode ${episodeNumber} is back on disk: cleared the removal stamp of ${cleared} queue row(s)`,
        );
      }
    } catch (error) {
      this.deps.logger.warn(
        `could not clear the removal stamp of episode ${episodeNumber}: ${describe(error)}`,
      );
    }
  }
}

const textOf = (parsed: ParsedReleaseData | undefined, key: string): string | null => {
  const value = parsed?.[key];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
};

/** Message of an unknown thrown value, for the log lines of the stamp cleanup above. */
const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
