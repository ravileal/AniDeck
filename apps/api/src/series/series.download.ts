import type { SeriesDeps } from './series.deps.js';
import { NotFoundException } from '@nestjs/common';
import type { Series } from '../db/types.js';
import { queuePhaseOf } from '../db/types.js';
import type { EpisodeDownloadDto } from './series.dto.js';
import { findEpisodeDownload } from './series.episodes.js';
import { toEpisodeFileDto } from './series.mapper.js';

/**
 * `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17).
 *
 * Reads the queue rows once and picks the newest active item covering the episode, falling back
 * to the newest in any state: that is how an imported episode still shows the torrent that
 * produced its file. A row whose `release_id` was nulled answers `torrent: null` instead of
 * inventing provenance, and no covering row is a 404 `no_download`.
 */

export type SeriesDownloadDeps = Pick<SeriesDeps, 'queueRepo' | 'episodeRepo'>;

export const downloadEpisode = async (
  deps: SeriesDownloadDeps,
  series: Series,
  season: number,
  number: number,
): Promise<EpisodeDownloadDto> => {
  const downloads = await deps.queueRepo.listBySeriesWithContext(series.id);
  const match = findEpisodeDownload(downloads, season, number);
  if (match === null) throw new NotFoundException({ error: 'no_download' });

  const item = match.item;
  const [transitions, rows] = await Promise.all([
    deps.queueRepo.listTransitions(item.id),
    deps.episodeRepo.listBySeries(series.id),
  ]);
  const row = rows.find((episode) => episode.season === season && episode.number === number);

  return {
    queueItemId: item.id,
    state: item.state,
    phase: queuePhaseOf(item.state, item.prepareState ?? null),
    prepareError: item.prepareError ?? null,
    jumpedAt: item.jumpedAt ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    pack: item.episodes.length > 1,
    season: item.season,
    episodes: [...item.episodes],
    torrent:
      item.release === null
        ? null
        : {
            indexer: item.release.indexer,
            title: item.release.title,
            guid: item.release.guid,
            infoHash: item.release.infoHash,
            size: item.release.size,
            seeders: item.release.seeders,
            category: item.release.category,
            publishedAt: item.release.publishedAt,
            score: item.release.score,
            verdict: item.release.verdict,
          },
    transitions: transitions.map((transition) => ({
      from: transition.from,
      to: transition.to,
      at: transition.at,
    })),
    file: row?.file === null || row?.file === undefined ? null : toEpisodeFileDto(row.file),
  };
};
