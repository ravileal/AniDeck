/** `download.queued` / `episode.grabbed` payloads of a fresh grab (T4.2). */
import type { AppConfig } from '../config/config.js';
import type { QueueItem, Release } from '../db/types.js';
import type { DownloadQueuedPayload, EpisodeGrabbedPayload } from './dto/grab.events.js';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';
import { inPlaceDirectory, narrowsToEpisodes, qualityOf } from './grab.helpers.js';

/** `download.queued` for a fresh row; only an in-place grab names a destination. */
export const buildGrabQueuedPayload = (
  config: AppConfig,
  item: QueueItem,
  release: Release,
  seriesTitle: string,
  activeEpisodes: readonly number[],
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
    ...(activeEpisodes.length === 0 ? {} : { active_episodes: [...activeEpisodes] }),
    narrow_to_episodes: narrowsToEpisodes(item.episodes, release.parsed),
    ...(isUnlabeledBatch(release.parsed) ? { season_agnostic: true } : {}),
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
