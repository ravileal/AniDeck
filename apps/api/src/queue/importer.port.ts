import { Injectable } from '@nestjs/common';
import type { QueueItem } from '../db/types.js';

/**
 * Importer boundary of the `download.completed` subscriber (task T4.3).
 *
 * The api does not know how a finished torrent becomes library files yet: T6.2 replaces the stub
 * with the real `ImporterCore` pipeline. Everything in between talks to this port only, so the
 * subscriber controller and its tests never depend on filesystem or naming behaviour.
 */

/** DI token; `AppModule` binds the stub here and T6.2 swaps the binding for the real service. */
export const IMPORT_PORT = 'ANIME_TRACKER_IMPORT_PORT';

/**
 * Hub payload of `download.completed` (docs/contracts.md §Hub event payloads), produced by the
 * transmission done-hook. Every field is optional; the item is resolved by `download_id` or hash.
 */
export interface DownloadCompletedPayload {
  event?: string;
  /** Infohash, uppercase; `info_hash` is the hub map's spelling, `hash` the documented one. */
  hash?: string;
  info_hash?: string;
  /** Torrent display name, used by the importer to locate the download directory. */
  name?: string;
  /** Absolute download directory inside `DOWNLOADS_PATH`. */
  dir?: string;
  /** Queue item id — present once T5.2 sends it along with the torrent hash. */
  download_id?: string;
  [key: string]: unknown;
}

/**
 * One import attempt: the library paths written (empty when existing files were reused) and
 * `already` when the real importer found nothing left to do.
 */
export interface ImportResult {
  imported: boolean;
  files: string[];
  already?: boolean;
}

/** What the queue needs from the importer: one item + one completion payload, nothing else. */
export interface ImporterPort {
  import(item: QueueItem, payload: DownloadCompletedPayload): Promise<ImportResult>;
}

/** T6.2 calls the interface `ImportPort`; both names are exported so either import works. */
export type ImportPort = ImporterPort;

/**
 * Task T4.3 stub: it claims success without touching the filesystem, so the state machine
 * (`published|downloading → importing → imported`) is exercised end to end. T6.2 replaces the
 * provider binding; keeping the stub behind `IMPORT_PORT` means no call site changes then.
 */
@Injectable()
export class StubImporter implements ImporterPort {
  async import(_item: QueueItem, _payload: DownloadCompletedPayload): Promise<ImportResult> {
    return { imported: true, files: [] };
  }
}
