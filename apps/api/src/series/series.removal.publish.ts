import type { Logger } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { EpisodeFile } from '../db/types.js';
import type { FileRemovedPayload, TorrentAction } from './series.events.js';
import { fileRemovedKey } from './series.events.js';
import { publishBestEffort } from './series.publish.js';
import type { EpisodeTorrent } from './series.torrent.js';

/**
 * The one `file.removed` publish of a library file that just disappeared (T25.3, T65).
 *
 * Both flows that unlink a library file owe the same event — the episode delete and the cancel that
 * takes back the files its own queue row imported — so the payload is built here instead of twice.
 * The key is the file row's id, which is why a retry of either flow publishes nothing new: the row
 * is gone, so there is no second event to send.
 */

/** What the event says about the file and the torrent behind it. */
export interface RemovedFileEvent {
  seriesId: number;
  /** Romaji title, as every other hub payload names the series. */
  title: string;
  season: number;
  episode: number;
  file: Pick<EpisodeFile, 'id' | 'path' | 'sourcePath'>;
  torrent: EpisodeTorrent;
  action: TorrentAction;
  /**
   * Whether the executor may delete the torrent's local data with it (spec 50). Defaults to
   * `false`: both flows through this builder (episode delete, queue cancel) unlink by name and
   * keep the rest of the pack. The series delete does not use this builder — it is the one flow
   * allowed to answer `true`, on the last `remove` of a hash.
   */
  torrentDeleteData?: boolean;
}

export const publishFileRemoved = async (
  publisher: EventPublisherPort,
  logger: Logger,
  event: RemovedFileEvent,
): Promise<void> => {
  await publishBestEffort<FileRemovedPayload>(publisher, logger, {
    topic: 'file.removed',
    payload: {
      event: 'EpisodeFileDelete',
      title: event.title,
      series_id: event.seriesId,
      season: event.season,
      episodes: [event.episode],
      path: event.file.path,
      torrent_path: event.file.sourcePath ?? null,
      info_hash: event.torrent.infoHash,
      download_id: event.torrent.downloadId,
      torrent_action: event.action,
      torrent_delete_data: event.torrentDeleteData ?? false,
    },
    idempotencyKey: fileRemovedKey(event.file.id),
  });
};
