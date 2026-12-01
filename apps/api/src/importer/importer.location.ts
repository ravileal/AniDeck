import { Inject, Injectable, Logger } from '@nestjs/common';
import path from 'node:path';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import type { QueueItem, Release } from '../db/types.js';
import type { DownloadCompletedPayload } from '../queue/importer.port.js';
import { ImportFailure, IMPORT_ERRORS } from './importer.errors.js';
import { findDirectoryByName, isInside, pathKind } from './files.service.js';

/**
 * Where the torrent data lives (task T6.2): a multi-file directory, or one file for a
 * single-file torrent, plus whether it already sits inside `LIBRARY_PATH` (in-place mode).
 *
 * Resolution order: payload `dir` (only inside `DOWNLOADS_PATH`, or inside `LIBRARY_PATH` when
 * in-place is on), its `<dir>/<name>` child when the hook reports the parent download dir, then
 * `<DOWNLOADS_PATH>/anime/<name>`, then a bounded search for the release title (the library first
 * in-place, the downloads tree otherwise).
 *
 * Transmission sends `TR_TORRENT_DIR` (e.g. `/downloads/anime` or, in-place, `/animes/<Series>`)
 * rather than the torrent folder, so preferring the named child is what keeps two finished
 * torrents from being imported together. A single-file torrent is returned as one file, never as
 * its whole parent directory.
 */

/** Where the torrent data lives: a directory, or one file for a single-file torrent. */
export interface DownloadLocation {
  readonly directory: string;
  readonly file: string | null;
  /** `true` when the data already sits inside `LIBRARY_PATH`, so the import must not move it. */
  readonly inPlace: boolean;
}

interface SearchTerms {
  readonly title: string;
  readonly name: string;
  /** The release title when the payload named no torrent, else the payload's name. */
  readonly conventional: string;
}

/** The three names a resolution searches with. */
const searchTermsOf = (release: Release | null, payload: DownloadCompletedPayload): SearchTerms => {
  const title = release?.title.trim() ?? '';
  const name = payloadName(payload);
  return { title, name, conventional: name === '' ? title : name };
};

/** The warning a completion nobody can place deserves; the message names every root searched. */
const missingMessage = (
  itemId: string,
  downloadsRoot: string,
  libraryRoot: string,
  inPlace: boolean,
): string =>
  `download directory for queue item ${itemId} not found below ${downloadsRoot}` +
  (inPlace ? ` or ${libraryRoot}` : '');

/** The payload's torrent name, trimmed; an absent one is the conventional-title fallback. */
const payloadName = (payload: DownloadCompletedPayload): string =>
  typeof payload.name === 'string' ? payload.name.trim() : '';

/** The payload's reported `dir`, trimmed; empty when the hook named none. */
const reportedDir = (payload: DownloadCompletedPayload): string =>
  typeof payload.dir === 'string' ? payload.dir.trim() : '';

/**
 * A directory the payload named but that belongs to several torrents: the shared root, the
 * downloads `anime/` folder, or (in-place) a series folder whose basename is not the torrent name.
 */
const isSharedDirectory = (base: string, root: string, name: string, inPlace: boolean): boolean => {
  const resolved = path.resolve(base);
  if (resolved === path.resolve(root)) return true;
  if (!inPlace && resolved === path.join(path.resolve(root), 'anime')) return true;
  return inPlace && name !== '' && path.basename(resolved) !== name;
};

@Injectable()
export class DownloadLocator {
  private readonly downloadsRoot: string;
  private readonly libraryRoot: string;
  private readonly inPlace: boolean;
  private readonly logger = new Logger(DownloadLocator.name);

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.downloadsRoot = path.resolve(config.downloadsPath);
    this.libraryRoot = path.resolve(config.libraryPath);
    this.inPlace = config.inPlace;
  }

  async resolve(
    item: QueueItem,
    payload: DownloadCompletedPayload,
    release: Release | null,
  ): Promise<DownloadLocation> {
    const { title, name, conventional } = searchTermsOf(release, payload);
    const reported = reportedDir(payload);
    if (reported !== '') {
      const fromPayload = await this.fromPayload(reported, name);
      if (fromPayload !== null) return fromPayload;
    }

    if (conventional !== '') {
      const fromConventional = await this.fromConventional(conventional);
      if (fromConventional !== null) return fromConventional;
    }

    const found = await this.byName(title === '' ? name : title);
    if (found !== null) return found;

    this.logger.warn(missingMessage(item.id, this.downloadsRoot, this.libraryRoot, this.inPlace));
    throw new ImportFailure(IMPORT_ERRORS.downloadDirMissing);
  }

  /**
   * The payload's own `dir`, resolved under the root that owns it: the downloads tree, or the
   * library when in-place mode put the torrent straight into the series folder (the plan must keep
   * the names there).
   */
  private async fromPayload(reported: string, name: string): Promise<DownloadLocation | null> {
    const base = path.isAbsolute(reported) ? reported : path.join(this.downloadsRoot, reported);
    if (isInside(this.downloadsRoot, base)) {
      return this.locate(base, name, this.downloadsRoot, false);
    }
    if (this.inPlace && isInside(this.libraryRoot, base)) {
      return this.locate(base, name, this.libraryRoot, true);
    }
    return null;
  }

  /** The conventional `<DOWNLOADS_PATH>/anime/<name>` location a multi-file torrent lands in. */
  private async fromConventional(conventional: string): Promise<DownloadLocation | null> {
    const candidate = path.join(this.downloadsRoot, 'anime', conventional);
    if (!isInside(this.downloadsRoot, candidate)) return null;
    const kind = await pathKind(candidate);
    if (kind === 'directory') return { directory: candidate, file: null, inPlace: false };
    if (kind === 'file') {
      return { directory: path.dirname(candidate), file: candidate, inPlace: false };
    }
    return null;
  }

  /**
   * The bounded search for the release title. A multi-file in-place torrent lives at
   * `<LIBRARY_PATH>/<Series>/<torrent name>`; searching the downloads tree first would miss it and
   * fail a completion that is already on disk.
   */
  private async byName(searchName: string): Promise<DownloadLocation | null> {
    if (searchName === '') return null;
    if (this.inPlace) {
      const inLibrary = await findDirectoryByName(this.libraryRoot, searchName);
      if (inLibrary !== null) return { directory: inLibrary, file: null, inPlace: true };
    }
    const found = await findDirectoryByName(this.downloadsRoot, searchName);
    return found === null ? null : { directory: found, file: null, inPlace: false };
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
    const child = await this.childOf(base, name, inPlace);
    if (child !== null) return child;

    const kind = await pathKind(base);
    if (kind === 'file') return { directory: path.dirname(base), file: base, inPlace };
    if (kind !== 'directory') return null;
    if (isSharedDirectory(base, root, name, inPlace)) return null;
    return { directory: base, file: null, inPlace };
  }

  /** The `<base>/<name>` child, which Transmission's parent-dir report makes the real location. */
  private async childOf(
    base: string,
    name: string,
    inPlace: boolean,
  ): Promise<DownloadLocation | null> {
    if (name === '') return null;
    const child = path.join(base, name);
    const kind = await pathKind(child);
    if (kind === 'directory') return { directory: child, file: null, inPlace };
    if (kind === 'file') return { directory: base, file: child, inPlace };
    return null;
  }
}
