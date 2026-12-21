import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { EPISODE_REPOSITORY, QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, QueueRepository } from '../db/ports.js';
import type { Episode, ParsedReleaseData, QueueItem, Release, Series } from '../db/types.js';
import { settleFilePlayback } from '../player/player.failures.js';
import type { PlayerFileVerdict } from '../player/player.failures.js';
import { fileIdentityOf } from '../player/player.probes.js';
import type { PlacedFile } from './copy.js';
import { ImportBlocklist } from './importer.blocklist.js';
import { ImportFailure, IMPORT_ERRORS } from './importer.errors.js';
import { ImportPublisher } from './importer.publish.js';
import type { ImportedFile } from './importer.publish.js';
import type { ImportPlan } from './map.types.js';

/**
 * The persistence half of an import (T6.2, T47, T52): one `episode_files` row per placed file, the
 * `has_file` flip, the removal-stamp cleanup, the refusal of a hopeless infohash and the
 * `media.imported` event.
 *
 * It is deliberately separate from the placement: the bytes are on disk before this runs, so a
 * failure here is a database fact, not a copy problem. The two side effects that are not episode
 * rows keep their own module — `importer.publish.ts` (the hub event, best effort by contract) and
 * `importer.blocklist.ts` (the refusal, one row per infohash) — so this class stays the
 * `episode_files` writer.
 */

export type { ImportedFile, MediaImportedPayload } from './importer.publish.js';

@Injectable()
export class ImportRecorder {
  private readonly logger = new Logger(ImportRecorder.name);

  constructor(
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    @Inject(ImportPublisher) private readonly events: ImportPublisher,
    @Inject(ImportBlocklist) private readonly refusals: ImportBlocklist,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    /**
     * T52: the removal stamp of the rows that imported this episode. Optional because an importer
     * with no queue repository simply has no stamp to clear, and the file is still placed.
     */
    @Optional()
    @Inject(QUEUE_REPOSITORY)
    private readonly queue: QueueRepository | null = null,
  ) {}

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
    verdicts: ReadonlyMap<string, PlayerFileVerdict | null> = new Map(),
  ): Promise<ImportedFile[]> {
    const known = new Map<number, Episode>();
    for (const episode of await this.episodes.listBySeries(item.seriesId, {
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
        const [created] = await this.episodes.createMany(item.seriesId, [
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

      await this.episodes.saveFile({
        episodeId: episode.id,
        path: file.targetPath,
        // The torrent's own name: `file.removed` unselects one file inside the pack (T25.3).
        sourcePath: file.sourcePath,
        // `copy`/`hardlink` here, `none` for an in-place import: the placement is a fact the library
        // scan has to state the same way, so both writers use the same column (T36 scan).
        method: file.method,
        queueItemId: item.id, // T65: a cancel takes back only the files this row imported.
        size: file.size,
        quality,
        releaseGroup,
        // Spec 58: the verdict (or its absence = unverified) is stored with the file row, against
        // the file identity the player was asked about; a failed probe never blocks the import.
        playback: settleFilePlayback(
          episode.file?.playback ?? null,
          fileIdentityOf(this.config.libraryPath, file.targetPath),
          verdicts.get(file.targetPath) ?? null,
        ),
      });
      await this.episodes.setHasFile(episode.id, true);
      // T52: the episode has a file again, so the removal stamp of the rows that imported it is no
      // longer true — kept, it would keep the re-imported file refused as if it were deleted.
      await this.clearRemovalStamp(item, file.episodeNumber);
      imported.push({ path: file.targetPath, episodeNumber: file.episodeNumber });
    }

    return imported;
  }

  /** One `media.imported` per placed file — see `importer.publish.ts` for the event's contract. */
  async publish(series: Series, item: QueueItem, imported: readonly ImportedFile[]): Promise<void> {
    await this.events.publish(series, item, imported);
  }

  /** Refuses the same infohash on the next grab — see `importer.blocklist.ts`. */
  async block(item: QueueItem, reason: string): Promise<void> {
    await this.refusals.refuse(item, reason);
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
    if (this.queue === null) return;
    try {
      const cleared = await this.queue.clearEpisodeRemoved(
        item.seriesId,
        item.season,
        episodeNumber,
      );
      if (cleared > 0) {
        this.logger.log(
          `episode ${episodeNumber} is back on disk: cleared the removal stamp of ${cleared} queue row(s)`,
        );
      }
    } catch (error) {
      this.logger.warn(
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
