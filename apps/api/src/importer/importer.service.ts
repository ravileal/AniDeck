/**
 * `download.completed` → library files (task T6.2).
 *
 * This is the real `IMPORT_PORT` implementation that replaces T4.3's `StubImporter`. It owns the
 * filesystem side (`ImporterCore` from T6.1) and the persistence side (`episode_files`,
 * `episodes.has_file`), publishes `media.imported`, and leaves the queue state machine to
 * `QueueService` — the subscriber already wraps this call in `importing → imported|failed`, so
 * doing it twice here would append duplicate transition rows.
 *
 * Failure policy: every import error is represented by a stable code (`ImportFailure.code`), so
 * `queue_items.last_error` remains machine-readable. `download_dir_missing` means the payload `dir`
 * resolved below neither `DOWNLOADS_PATH` nor, with `ANIME_INPLACE=1`, `LIBRARY_PATH`, and is
 * transient (the torrent may still be finishing); every other failure writes a `blocklist` row so
 * the grab endpoint refuses the same infohash instead of queueing a download that can only fail
 * again.
 *
 * T47 adds the player half of "imported": after the files are placed the player is asked to open
 * each one, and its verdict is recorded for the episode list. A player that cannot read the file
 * does not fail the download (the bytes are good and the hub cannot re-deliver a completion), it
 * turns the episode row into a preparation failure with a reason and a retry.
 *
 * The work is split around this class: `importer.errors.ts` owns the codes, `importer.location.ts`
 * resolves the payload path to a directory and `importer.recorder.ts` writes the rows and the
 * event. The order of the side effects stays here: resolve → list files → plan → place → verify →
 * persist → publish.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { nowIso } from '../db/codec.js';
import {
  DATABASE_CONTEXT,
  EPISODE_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import type { ParsedReleaseData, QueueItem } from '../db/types.js';
import { PLAYER_FILE_VERDICTS } from '../player/player.port.js';
import type { PlayerFileVerdictPort } from '../player/player.port.js';
import type {
  DownloadCompletedPayload,
  ImportResult,
  ImporterPort,
} from '../queue/importer.port.js';
import type { PlacedFile } from './copy.js';
import { describeVideoFile, listVideoFiles } from './files.service.js';
import {
  IMPORT_ERRORS,
  ImportFailure,
  RETRYABLE_IMPORT_ERRORS,
  toFailure,
} from './importer.errors.js';
import { DownloadLocator } from './importer.location.js';
import { ImportRecorder } from './importer.recorder.js';
import { ImporterCore } from './index.js';
import type { ImportFile } from './map.types.js';
import path from 'node:path';

export { IMPORT_ERRORS, RETRYABLE_IMPORT_ERRORS, ImportFailure } from './importer.errors.js';
export type { ImportErrorCode } from './importer.errors.js';
export type { ImportedFile, MediaImportedPayload } from './importer.recorder.js';

@Injectable()
export class ImporterService implements ImporterPort {
  private readonly logger = new Logger(ImporterService.name);
  private readonly core: ImporterCore;
  private readonly locator: DownloadLocator;
  private readonly recorder: ImportRecorder;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SERIES_REPOSITORY) private readonly series: SeriesRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort,
    /**
     * T47: the player has to confirm it can open the files this import placed. Optional because a
     * stack without a player has nothing to confirm — absent means "nobody to ask", never "failed".
     */
    @Optional()
    @Inject(PLAYER_FILE_VERDICTS)
    private readonly fileVerdicts: PlayerFileVerdictPort | null = null,
    /**
     * T52: the removal stamp of the rows that imported this episode. Optional for the same reason as
     * the verdicts above — an importer with no queue repository simply has no stamp to clear, and
     * the file is still placed.
     */
    @Optional()
    @Inject(QUEUE_REPOSITORY)
    private readonly queue: QueueRepository | null = null,
  ) {
    this.core = new ImporterCore({
      libraryRoot: config.libraryPath,
      mode: config.importMode,
    });
    this.locator = new DownloadLocator({
      downloadsRoot: path.resolve(config.downloadsPath),
      libraryRoot: path.resolve(config.libraryPath),
      inPlace: config.inPlace,
      logger: this.logger,
    });
    this.recorder = new ImportRecorder({
      episodes: this.episodes,
      queue: this.queue,
      publisher: this.publisher,
      logger: this.logger,
    });
  }

  async import(item: QueueItem, payload: DownloadCompletedPayload): Promise<ImportResult> {
    // The subscriber normally short-circuits this, but the port is also called directly and the
    // requirement is that the importer itself is idempotent on an already-imported item.
    if (item.state === 'imported') return { imported: true, files: [], already: true };

    try {
      return await this.runImport(item, payload);
    } catch (error) {
      const failure = toFailure(error);
      if (!RETRYABLE_IMPORT_ERRORS.has(failure.code)) await this.block(item, failure.code);
      throw failure;
    }
  }

  private async runImport(
    item: QueueItem,
    payload: DownloadCompletedPayload,
  ): Promise<ImportResult> {
    const series = await this.series.findById(item.seriesId);
    if (series === null) throw new ImportFailure(IMPORT_ERRORS.seriesNotFound);

    const release = item.releaseId === null ? null : await this.releases.findById(item.releaseId);
    const location = await this.locator.resolve(item, payload, release);
    if (location.inPlace) {
      this.logger.log(
        `queue item ${item.id} imports in-place from ${location.directory} (nothing is moved)`,
      );
    }

    const files = await this.listFiles(location.directory, location.file);
    if (files.length === 0) throw new ImportFailure(IMPORT_ERRORS.noVideoFiles);

    const plan = this.core.plan({
      files,
      seriesTitleRomaji: series.titleRomaji,
      season: item.season,
      episodeTitles: await this.episodeTitles(series.id, item.season),
      parsedEpisodes: [...item.episodes],
      isSeasonPack: isPackOrBatch(release?.parsed),
      // In-place: the full path the downloader chose is already the final library path.
      keepSourceName: location.inPlace,
    });
    if (plan.episodes.length === 0) throw new ImportFailure(IMPORT_ERRORS.noVideoFiles);

    const placement = await this.core.place(plan);
    const conflict = placement.conflicts[0];
    if (conflict !== undefined) throw new ImportFailure(conflict.reason);

    const placed = [...placement.placed, ...placement.skipped];
    if (placed.length === 0) throw new ImportFailure(IMPORT_ERRORS.noVideoFiles);

    // T47: "arquivo no lugar" and "player consegue abrir" are two facts. The bytes are placed;
    // this asks the player to open each one *before* the row is persisted as a file, so the episode
    // list never paints "pronto" over a file the player could not read.
    await this.verifyWithPlayer(placed);

    const imported = await this.recorder.persist(item, placed, plan, release);
    await this.recorder.publish(series, item, imported);

    return { imported: true, files: imported.map((file) => file.path) };
  }

  /** The plan's input files: a whole directory, or the single file the payload named. */
  private async listFiles(directory: string, file: string | null): Promise<ImportFile[]> {
    if (file === null) return listVideoFiles(directory);
    const described = await describeVideoFile(file);
    return described === null ? [] : [described];
  }

  /**
   * Asks the player to open every placed file and records the verdict (T47).
   *
   * This never fails the import: the download itself succeeded, and turning a player outage into a
   * failed download would throw away a good file and block the infohash for a problem that is not
   * the torrent's. The verdict is what the episode row reads — a file whose probe failed is
   * `player_unavailable` ("falha de preparo") with a reason and a retry, never `imported`.
   */
  private async verifyWithPlayer(placed: readonly PlacedFile[]): Promise<void> {
    if (this.fileVerdicts === null) return;
    for (const file of placed) {
      const verdict = await this.fileVerdicts.verifyLibraryFile(file.targetPath);
      if (verdict.ok) continue;
      this.logger.warn(
        `queue item file ${file.targetPath} is in place but the player could not open it: ${verdict.reason ?? 'unknown'} (episode ${file.episodeNumber})`,
      );
    }
  }

  /** Episode titles are the naming input; a missing/null title falls back in `naming.ts`. */
  private async episodeTitles(seriesId: number, season: number): Promise<Record<number, string>> {
    const episodes = await this.episodes.listBySeries(seriesId, { season });
    const titles: Record<number, string> = {};
    for (const episode of episodes) {
      if (typeof episode.title === 'string' && episode.title.trim() !== '') {
        titles[episode.number] = episode.title;
      }
    }
    return titles;
  }

  /** One row per infohash; an empty hash (magnet-only grab) cannot be blocked by definition. */
  private async block(item: QueueItem, reason: string): Promise<void> {
    const infoHash = item.infoHash?.trim().toLowerCase() ?? '';
    if (infoHash === '') return;

    try {
      await this.database
        .knex('blocklist')
        .insert({
          info_hash: infoHash,
          series_id: item.seriesId,
          release_id: item.releaseId,
          reason,
          created_at: nowIso(),
        })
        .onConflict('info_hash')
        .ignore();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`could not block infohash ${infoHash}: ${message}`);
    }
  }
}

/**
 * A grabbed season pack/batch, read from the opaque `parsed` JSON (T9.19). It only feeds the
 * parsed-episode fallback of the plan, so a garbage value degrades to `false`.
 */
const isPackOrBatch = (parsed: ParsedReleaseData | undefined): boolean =>
  parsed?.['isSeasonPack'] === true || parsed?.['isBatch'] === true;
