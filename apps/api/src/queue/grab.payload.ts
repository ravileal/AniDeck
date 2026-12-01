/** `download.queued` / `episode.grabbed` payloads of a fresh grab (T4.2). */
import type { AppConfig } from '../config/config.js';
import type { QueueItem, Release } from '../db/types.js';
import type { DownloadQueuedPayload, EpisodeGrabbedPayload } from './dto/grab.events.js';
import { inPlaceDirectory, narrowsToEpisodes, qualityOf } from './grab.helpers.js';

/** `download.queued` for a fresh row; only an in-place grab names a destination. */
export const buildGrabQueuedPayload = (
  config: AppConfig,
  item: QueueItem,
  release: Release,
  seriesTitle: string,
): DownloadQueuedPayload => {
  const dir = inPlaceDirectory(config, seriesTitle);
  return {
    download_id: item.id,
    title: release.title,
    magnet: item.magnet,
    torrent_url: item.torrentUrl,
    info_hash: item.infoHash,
    series_id: release.seriesId,
    series_title: seriesTitle,
    // Only in-place grabs name a destination; otherwise the download dir is the client's own.
    ...(dir === undefined ? {} : { dir }),
    season: item.season,
    episodes: [...item.episodes],
    narrow_to_episodes: narrowsToEpisodes(item.episodes, release.parsed),
    indexer: release.indexer,
    size: release.size,
    quality: qualityOf(release.parsed),
  };
};

/** `episode.grabbed` for the row just published. */
export const buildGrabbedPayload = (
  item: QueueItem,
  seriesTitle: string,
  seriesId: number,
): EpisodeGrabbedPayload => ({
  event: 'Grab',
  title: seriesTitle,
  series_id: seriesId,
  season: item.season,
  episodes: [...item.episodes],
  download_id: item.id,
  path: null,
});
