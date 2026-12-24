/** `download.queued` payload shared by the grab and the queue retry. */
import type { AppConfig } from '../config/config.js';
import type { ParsedReleaseData, QueueItem, Release } from '../db/types.js';
import type { DownloadQueuedPayload } from './dto/grab.events.js';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';
import { inPlaceDirectory, narrowsToEpisodes } from './grab.helpers.js';

/** The release's resolution as a quality label, or `null` when the parse carries none. */
export const qualityOf = (parsed: ParsedReleaseData): string | null => {
  const resolution = parsed.resolution;
  return typeof resolution === 'string' && resolution !== '' ? resolution : null;
};

/**
 * `download.queued` for a grab or a retry; a deleted release degrades to the queue row's own data.
 */
export const buildQueuedPayload = (
  config: AppConfig,
  item: QueueItem,
  release: Release | null,
  seriesTitle: string,
  activeEpisodes: readonly number[],
): DownloadQueuedPayload => {
  const parsed: ParsedReleaseData = release?.parsed ?? {};
  const dir = inPlaceDirectory(config, seriesTitle);
  return {
    download_id: item.id,
    title: release?.title ?? seriesTitle,
    magnet: item.magnet,
    torrent_url: item.torrentUrl,
    info_hash: item.infoHash,
    series_id: item.seriesId,
    series_title: seriesTitle,
    ...(dir === undefined ? {} : { dir }),
    season: item.season,
    episodes: [...item.episodes],
    ...(activeEpisodes.length === 0 ? {} : { active_episodes: [...activeEpisodes] }),
    narrow_to_episodes: narrowsToEpisodes(item.episodes, parsed),
    ...(isUnlabeledBatch(parsed) ? { season_agnostic: true } : {}),
    indexer: release?.indexer ?? 'unknown',
    size: release?.size ?? 0,
    quality: qualityOf(parsed),
  };
};
