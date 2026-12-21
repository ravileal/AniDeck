/**
 * `download.completed` → library files (task T6.2).
 *
 * This is the real `IMPORT_PORT` implementation that replaces T4.3's `StubImporter`. It owns the
 * order of the side effects — resolve → list files → plan → place → verify → persist → publish —
 * and leaves the queue state machine to `QueueService` (the subscriber already wraps this call in
 * `importing → imported|failed`, so doing it twice here would append duplicate transition rows).
 *
 * Failure policy: every import error is represented by a stable code (`ImportFailure.code`), so
 * `queue_items.last_error` remains machine-readable. `download_dir_missing` means the payload `dir`
 * resolved below neither `DOWNLOADS_PATH` nor, with `ANIME_INPLACE=1`, `LIBRARY_PATH`, and is
 * transient (the torrent may still be finishing), as is `requested_files_missing` (the payload
 * resolved but holds none of the requested episodes yet — a completion fired on a stale 100% of
 * a shared pack torrent); every other failure blocks the infohash so the
 * grab endpoint refuses a download that can only fail again.
 *
 * T47 adds the player half of "imported": after the files are placed the player is asked to open
 * each one, and its verdict is recorded for the episode list. A player that cannot read the file
 * does not fail the download (the bytes are good and the hub cannot re-deliver a completion), it
 * turns the episode row into a preparation failure with a reason and a retry.
 *
 * The work is split around this class, one module per question it asks: `importer.source.ts` reads
 * the rows the item names, `importer.files.ts` answers what is on disk and whether the player opens
 * it, `importer.location.ts` resolves the payload path to a directory, `importer.recorder.ts`
 * writes the rows, the refusal and the event, and `ImporterCore` plans and places.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  IMPORT_ERRORS,
  ImportFailure,
  RETRYABLE_IMPORT_ERRORS,
  toFailure,
} from './importer.errors.js';
import { ImportFiles } from './importer.files.js';
import { DownloadLocator } from './importer.location.js';
import { ImportRecorder } from './importer.recorder.js';
import { ImportSource } from './importer.source.js';
import { ImporterCore } from './index.js';
import type {
  DownloadCompletedPayload,
  ImportResult,
  ImporterPort,
} from '../queue/importer.port.js';
import type { ParsedReleaseData, QueueItem } from '../db/types.js';

export { IMPORT_ERRORS, RETRYABLE_IMPORT_ERRORS, ImportFailure } from './importer.errors.js';
export type { ImportErrorCode } from './importer.errors.js';
export type { ImportedFile, MediaImportedPayload } from './importer.recorder.js';

@Injectable()
export class ImporterService implements ImporterPort {
  private readonly logger = new Logger(ImporterService.name);

  constructor(
    @Inject(ImportSource) private readonly source: ImportSource,
    @Inject(ImportFiles) private readonly files: ImportFiles,
    @Inject(DownloadLocator) private readonly locator: DownloadLocator,
    @Inject(ImportRecorder) private readonly recorder: ImportRecorder,
    @Inject(ImporterCore) private readonly core: ImporterCore,
  ) {}

  async import(item: QueueItem, payload: DownloadCompletedPayload): Promise<ImportResult> {
    // The subscriber normally short-circuits this, but the port is also called directly and the
    // requirement is that the importer itself is idempotent on an already-imported item.
    if (item.state === 'imported') return { imported: true, files: [], already: true };

    try {
      return await this.runImport(item, payload);
    } catch (error) {
      const failure = toFailure(error);
      if (!RETRYABLE_IMPORT_ERRORS.has(failure.code)) await this.recorder.block(item, failure.code);
      throw failure;
    }
  }

  private async runImport(
    item: QueueItem,
    payload: DownloadCompletedPayload,
  ): Promise<ImportResult> {
    const { series, release } = await this.source.load(item);
    const location = await this.locator.resolve(item, payload, release);
    if (location.inPlace) {
      this.logger.log(
        `queue item ${item.id} imports in-place from ${location.directory} (nothing is moved)`,
      );
    }

    const files = await this.files.list(location.directory, location.file);
    if (files.length === 0) throw new ImportFailure(IMPORT_ERRORS.noVideoFiles);

    const plan = this.core.plan({
      files,
      seriesTitleRomaji: series.titleRomaji,
      season: item.season,
      episodeTitles: await this.files.titles(series.id, item.season),
      parsedEpisodes: [...item.episodes],
      isSeasonPack: isPackOrBatch(release?.parsed),
      // In-place: the full path the downloader chose is already the final library path.
      keepSourceName: location.inPlace,
    });
    if (plan.episodes.length === 0) throw emptyPlanFailure(item.episodes);

    const placement = await this.core.place(plan);
    const conflict = placement.conflicts[0];
    if (conflict !== undefined) throw new ImportFailure(conflict.reason);

    const placed = [...placement.placed, ...placement.skipped];
    if (placed.length === 0) throw new ImportFailure(IMPORT_ERRORS.noVideoFiles);

    // T47 + spec 58: "arquivo no lugar" and "player consegue abrir" are two facts. The bytes are
    // placed; this asks the player to open each one *before* the row is persisted as a file, and
    // the verdicts travel to the recorder so they are stored with the file row (never memory-only).
    const verdicts = await this.files.verify(placed);

    const imported = await this.recorder.persist(item, placed, plan, release, verdicts);
    await this.recorder.publish(series, item, imported);

    return { imported: true, files: imported.map((file) => file.path) };
  }
}

/**
 * A grabbed season pack/batch, read from the opaque `parsed` JSON (T9.19). It only feeds the
 * parsed-episode fallback of the plan, so a garbage value degrades to `false`.
 */
const isPackOrBatch = (parsed: ParsedReleaseData | undefined): boolean =>
  parsed?.['isSeasonPack'] === true || parsed?.['isBatch'] === true;

/**
 * Videos are on disk but none of them is an episode this row requested: the payload belongs to
 * an earlier wanted subset of the same pack and the requested files have not landed yet, so the
 * deferral is transient. A row that named no episodes keeps the fatal `no_video_files`.
 */
const emptyPlanFailure = (requested: readonly number[]): ImportFailure =>
  new ImportFailure(
    requested.length > 0 ? IMPORT_ERRORS.requestedFilesMissing : IMPORT_ERRORS.noVideoFiles,
  );
