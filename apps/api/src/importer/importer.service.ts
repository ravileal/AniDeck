/**
 * `download.completed` → library files (task T6.2).
 *
 * This is the real `IMPORT_PORT` implementation that replaces T4.3's `StubImporter`. It owns the
 * filesystem side (`ImporterCore` from T6.1) and the persistence side (`episode_files`,
 * `episodes.has_file`), publishes `media.imported`, and leaves the queue state machine to
 * `QueueService` — the subscriber already wraps this call in `importing → imported|failed`, so
 * doing it twice here would append duplicate transition rows.
 *
 * Failure policy: every import error is represented by a stable code (`ImportFailure.message`), so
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
import type { Episode, ParsedReleaseData, QueueItem, Release, Series } from '../db/types.js';
import { PLAYER_FILE_VERDICTS } from '../player/player.port.js';
import type { PlayerFileVerdictPort } from '../player/player.port.js';
import type {
  DownloadCompletedPayload,
  ImportResult,
  ImporterPort,
} from '../queue/importer.port.js';
import type { PlacedFile } from './copy.js';
import {
  describeVideoFile,
  findDirectoryByName,
  isInside,
  listVideoFiles,
  pathKind,
} from './files.service.js';
import { ImporterCore } from './index.js';
import type { ImportFile, ImportPlan } from './map.js';
import path from 'node:path';

/** Error codes the queue's `last_error` can carry after this task. */
export const IMPORT_ERRORS = {
  /**
   * The payload `dir` is below no accepted root. In-place (`ANIME_INPLACE=1`) adds `LIBRARY_PATH`
   * as a second root, so the old copy flow keeps failing exactly as before when it is off.
   */
  downloadDirMissing: 'download_dir_missing',
  targetExists: 'target_exists',
  noVideoFiles: 'no_video_files',
  seriesNotFound: 'series_not_found',
  episodeMissing: 'episode_missing',
  importFailed: 'import_failed',
} as const;

export type ImportErrorCode = (typeof IMPORT_ERRORS)[keyof typeof IMPORT_ERRORS];

/**
 * Failures that a later attempt can still fix; everything else gets a blocklist row.
 *
 * `target_exists` belongs here (T25.1): it means a *different* file already occupies the target
 * path, which the user resolves by deleting that file from the series screen. Blocking the infohash
 * for it turned "excluir e baixar de novo" into a permanent `409 release_blocked`.
 */
export const RETRYABLE_IMPORT_ERRORS: ReadonlySet<string> = new Set([
  IMPORT_ERRORS.downloadDirMissing,
  IMPORT_ERRORS.targetExists,
]);

/** One error type so the code survives the throw up to `QueueService.complete`. */
export class ImportFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ImportFailure';
  }
}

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

/** Where the torrent data lives: a multi-file directory, or one file for a single-file torrent. */
interface DownloadLocation {
  readonly directory: string;
  readonly file: string | null;
  /** `true` when the data already sits inside `LIBRARY_PATH`, so the import must not move it. */
  readonly inPlace: boolean;
}

@Injectable()
export class ImporterService implements ImporterPort {
  private readonly logger = new Logger(ImporterService.name);
  private readonly core: ImporterCore;
  private readonly downloadsRoot: string;
  private readonly libraryRoot: string;
  private readonly inPlace: boolean;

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
    this.downloadsRoot = path.resolve(config.downloadsPath);
    this.libraryRoot = path.resolve(config.libraryPath);
    this.inPlace = config.inPlace;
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
    const location = await this.resolveDownloadLocation(item, payload, release);
    if (location.inPlace) {
      this.logger.log(
        `queue item ${item.id} imports in-place from ${location.directory} (nothing is moved)`,
      );
    }

    const files =
      location.file === null
        ? await listVideoFiles(location.directory)
        : [await describeVideoFile(location.file)].filter(
            (file): file is ImportFile => file !== null,
          );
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

    const imported = await this.persist(item, placed, plan, release);
    await this.publishImported(series, item, imported);

    return { imported: true, files: imported.map((file) => file.path) };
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

  /**
   * Resolution order from the task: payload `dir` (only inside `DOWNLOADS_PATH`, or inside
   * `LIBRARY_PATH` when in-place is on), its `<dir>/<name>` child when the hook reports the parent
   * download dir, then `<DOWNLOADS_PATH>/anime/<name>`, then a bounded search for the release title
   * (the library first in-place, the downloads tree otherwise).
   *
   * Transmission sends `TR_TORRENT_DIR` (e.g. `/downloads/anime` or, in-place, `/animes/<Series>`)
   * rather than the torrent folder, so preferring the named child is what keeps two finished
   * torrents from being imported together. A single-file torrent is returned as one file, never as
   * its whole parent directory.
   */
  private async resolveDownloadLocation(
    item: QueueItem,
    payload: DownloadCompletedPayload,
    release: Release | null,
  ): Promise<DownloadLocation> {
    const title = release?.title.trim() ?? '';
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const conventional = name !== '' ? name : title;

    const reported = typeof payload.dir === 'string' ? payload.dir.trim() : '';
    if (reported !== '') {
      const base = path.isAbsolute(reported) ? reported : path.join(this.downloadsRoot, reported);
      if (isInside(this.downloadsRoot, base)) {
        const location = await this.locate(base, name, this.downloadsRoot, false);
        if (location !== null) return location;
      } else if (this.inPlace && isInside(this.libraryRoot, base)) {
        // The download client wrote straight into the series folder: the plan must keep the names.
        const location = await this.locate(base, name, this.libraryRoot, true);
        if (location !== null) return location;
      }
    }

    if (conventional !== '') {
      const candidate = path.join(this.downloadsRoot, 'anime', conventional);
      if (isInside(this.downloadsRoot, candidate)) {
        const kind = await pathKind(candidate);
        if (kind === 'directory') return { directory: candidate, file: null, inPlace: false };
        if (kind === 'file') {
          return { directory: path.dirname(candidate), file: candidate, inPlace: false };
        }
      }
    }

    const searchName = title !== '' ? title : name;
    if (searchName !== '') {
      // A multi-file in-place torrent lives at `<LIBRARY_PATH>/<Series>/<torrent name>`; searching
      // the downloads tree first would miss it and fail a completion that is already on disk.
      if (this.inPlace) {
        const found = await findDirectoryByName(this.libraryRoot, searchName);
        if (found !== null) return { directory: found, file: null, inPlace: true };
      }
      const found = await findDirectoryByName(this.downloadsRoot, searchName);
      if (found !== null) return { directory: found, file: null, inPlace: false };
    }

    this.logger.warn(
      `download directory for queue item ${item.id} not found below ${this.downloadsRoot}` +
        (this.inPlace ? ` or ${this.libraryRoot}` : ''),
    );
    throw new ImportFailure(IMPORT_ERRORS.downloadDirMissing);
  }

  /**
   * Resolve one payload path against one allowed root. The `<base>/<name>` child wins because
   * Transmission reports the parent download dir; a file is always accepted. A directory is refused
   * when it is the shared root itself, and in-place also refuses a whole series folder when the
   * payload named a torrent that is not there — that would sweep older episodes into this import.
   */
  private async locate(
    base: string,
    name: string,
    root: string,
    inPlace: boolean,
  ): Promise<DownloadLocation | null> {
    if (name !== '') {
      const child = path.join(base, name);
      const childKind = await pathKind(child);
      if (childKind === 'directory') return { directory: child, file: null, inPlace };
      if (childKind === 'file') return { directory: base, file: child, inPlace };
    }

    const kind = await pathKind(base);
    if (kind === 'file') return { directory: path.dirname(base), file: base, inPlace };
    if (kind === 'directory') {
      const resolved = path.resolve(base);
      if (resolved === path.resolve(root)) return null;
      if (!inPlace && resolved === path.join(path.resolve(root), 'anime')) return null;
      // In-place: a series folder is shared by several releases, so only the torrent's own child
      // folder (basename equal to the payload name) may be treated as this one torrent.
      if (inPlace && name !== '' && path.basename(resolved) !== name) return null;
      return { directory: base, file: null, inPlace };
    }

    return null;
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

  /**
   * Writes one `episode_files` row and flips `has_file` per placed/skipped episode. An episode the
   * metadata sync never materialised is created on the spot by its number, so an import can never
   * silently drop a file for lack of a row. Returns each file with its episode number so the
   * publisher can emit one event per file.
   */
  private async persist(
    item: QueueItem,
    placed: readonly PlacedFile[],
    plan: ImportPlan,
    release: Release | null,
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
      await this.episodes.setHasFile(episode.id, true);
      // T52: the episode has a file again, so the removal stamp of the rows that imported it is no
      // longer true — kept, it would keep the re-imported file refused as if it were deleted.
      await this.clearRemovalStamp(item, file.episodeNumber);
      imported.push({ path: file.targetPath, episodeNumber: file.episodeNumber });
    }

    return imported;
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

  /**
   * Best-effort publish: the DB is already durable, so a hub outage must not fail the import.
   *
   * One `media.imported` per placed file, in episode order, each carrying that file's own `path`
   * and a single-episode `episodes` array: a subscriber that only reads one `path` (the media-stack
   * translator) must receive every file of a pack, not just the first. The idempotency key carries
   * the episode number for the same reason — a shared key would make the hub drop all but one.
   */
  private async publishImported(
    series: Series,
    item: QueueItem,
    imported: readonly ImportedFile[],
  ): Promise<void> {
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
        await this.publisher.publish('media.imported', payload, {
          idempotencyKey: `import:${item.id}:${file.episodeNumber}`,
        });
      } catch (error) {
        // One failed file must not swallow the rest of the pack.
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `could not publish media.imported for ${item.id} episode ${file.episodeNumber}: ${message}`,
        );
      }
    }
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

const toFailure = (error: unknown): ImportFailure => {
  if (error instanceof ImportFailure) return error;
  const message = error instanceof Error ? error.message.trim() : String(error).trim();
  return new ImportFailure(message === '' ? IMPORT_ERRORS.importFailed : message);
};

const textOf = (parsed: ParsedReleaseData | undefined, key: string): string | null => {
  const value = parsed?.[key];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
};

/**
 * A grabbed season pack/batch, read from the opaque `parsed` JSON (T9.19). It only feeds the
 * parsed-episode fallback of the plan, so a garbage value degrades to `false`.
 */
const isPackOrBatch = (parsed: ParsedReleaseData | undefined): boolean =>
  parsed?.['isSeasonPack'] === true || parsed?.['isBatch'] === true;

/** Message of an unknown thrown value, for the log lines of the stamp cleanup above. */
const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
