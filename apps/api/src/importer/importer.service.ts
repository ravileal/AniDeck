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
 * `queue_items.last_error` remains machine-readable. `download_dir_missing` is transient (the
 * torrent may still be finishing); every other failure writes a `blocklist` row so the grab
 * endpoint refuses the same infohash instead of queueing a download that can only fail again.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { nowIso } from '../db/codec.js';
import {
  DATABASE_CONTEXT,
  EPISODE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type { EpisodeRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { Episode, ParsedReleaseData, QueueItem, Release, Series } from '../db/types.js';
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
}

@Injectable()
export class ImporterService implements ImporterPort {
  private readonly logger = new Logger(ImporterService.name);
  private readonly core: ImporterCore;
  private readonly downloadsRoot: string;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SERIES_REPOSITORY) private readonly series: SeriesRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort,
  ) {
    this.core = new ImporterCore({
      libraryRoot: config.libraryPath,
      mode: config.importMode,
    });
    this.downloadsRoot = path.resolve(config.downloadsPath);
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
    });
    if (plan.episodes.length === 0) throw new ImportFailure(IMPORT_ERRORS.noVideoFiles);

    const placement = await this.core.place(plan);
    const conflict = placement.conflicts[0];
    if (conflict !== undefined) throw new ImportFailure(conflict.reason);

    const placed = [...placement.placed, ...placement.skipped];
    if (placed.length === 0) throw new ImportFailure(IMPORT_ERRORS.noVideoFiles);

    const imported = await this.persist(item, placed, plan, release);
    await this.publishImported(series, item, imported);

    return { imported: true, files: imported.map((file) => file.path) };
  }

  /**
   * Resolution order from the task: payload `dir` (only inside `DOWNLOADS_PATH`), its
   * `<dir>/<name>` child when the hook reports the parent download dir, then
   * `<DOWNLOADS_PATH>/anime/<name>`, then a bounded search for the release title.
   *
   * Transmission sends `TR_TORRENT_DIR` (e.g. `/downloads/anime`) rather than the torrent folder,
   * so preferring the named child is what keeps two finished torrents from being imported
   * together. A single-file torrent is returned as one file, never as its whole parent directory.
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
        if (name !== '') {
          const child = path.join(base, name);
          const childKind = await pathKind(child);
          if (childKind === 'directory') return { directory: child, file: null };
          if (childKind === 'file') return { directory: base, file: child };
        }
        const kind = await pathKind(base);
        // `DOWNLOADS_PATH` and its `anime/` parent are shared, never one torrent: accepting them
        // as a directory would import every finished download at once.
        const shared =
          path.resolve(base) === this.downloadsRoot ||
          path.resolve(base) === path.join(this.downloadsRoot, 'anime');
        if (kind === 'directory' && !shared) return { directory: base, file: null };
        if (kind === 'file') return { directory: path.dirname(base), file: base };
      }
    }

    if (conventional !== '') {
      const candidate = path.join(this.downloadsRoot, 'anime', conventional);
      if (isInside(this.downloadsRoot, candidate)) {
        const kind = await pathKind(candidate);
        if (kind === 'directory') return { directory: candidate, file: null };
        if (kind === 'file') return { directory: path.dirname(candidate), file: candidate };
      }
    }

    const searchName = title !== '' ? title : name;
    if (searchName !== '') {
      const found = await findDirectoryByName(this.downloadsRoot, searchName);
      if (found !== null) return { directory: found, file: null };
    }

    this.logger.warn(
      `download directory for queue item ${item.id} not found below ${this.downloadsRoot}`,
    );
    throw new ImportFailure(IMPORT_ERRORS.downloadDirMissing);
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
        size: file.size,
        quality,
        releaseGroup,
      });
      await this.episodes.setHasFile(episode.id, true);
      imported.push({ path: file.targetPath, episodeNumber: file.episodeNumber });
    }

    return imported;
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
