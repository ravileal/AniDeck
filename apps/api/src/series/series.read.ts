import type { Logger } from '@nestjs/common';
import type { AppConfig } from '../config/config.js';
import type { Episode, Series } from '../db/types.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { PlayerFileVerdict } from '../player/player.port.js';
import { resolveStoredFileVerdict } from '../player/player.probes.js';
import type { SeriesDeps } from './series.deps.js';
import { describe } from './series.errors.js';
import { isPendingAnilistId } from './series.identity.js';
import type { EpisodeDto, SeriesRelationDto } from './series.dto.js';
import { buildEpisodeList } from './series.episodes.js';
import { toSeriesRelationDto } from './series.mapper.js';
import type { AniListPort } from './series.providers.js';

/**
 * The read/compose paths of a series (T9.3, T9.10, T9.15, T9.17, T47).
 *
 * `GET /series/:id` and `GET /series/:id/episodes` must never disagree, so both call
 * `completeEpisodeList` — one read of rows, releases, queue rows and the AniList schedule per
 * request. Metadata is best-effort: an AniList outage degrades relations and air dates, never the
 * series payload.
 *
 * Read-only by construction: nothing here persists a row.
 */

export type SeriesReadDeps = Pick<
  SeriesDeps,
  'seriesRepo' | 'episodeRepo' | 'releaseRepo' | 'queueRepo' | 'aniList' | 'config' | 'logger'
>;

/**
 * The complete episode list of the series' one season (tasks T9.10, T9.15, T9.17): persisted
 * rows unioned with the numbers a persisted same-season release proves exist, enriched with the
 * AniList schedule and the queue rows behind each episode. Called once per detail request so
 * `GET /series/:id` and `GET /series/:id/episodes` can never disagree; it reads only, never
 * materialises a row.
 */
export const completeEpisodeList = async (
  deps: SeriesReadDeps,
  series: Series,
): Promise<EpisodeDto[]> => {
  const [rows, releases, downloads, airDates] = await Promise.all([
    deps.episodeRepo.listBySeries(series.id),
    // T18.7: the episode list is not a price read, so it must stay on the stored rows. It reads
    // only their `parsed` (`namedNumbers` ← `parsedEpisodes`, `belongsToSeason` ← `parsedSeason`);
    // no verdict, score or reason reaches `GET /series/:id`. A rule change therefore cannot make
    // this list stale, and `ReleasesService` must not be injected here to "fix" it a second time.
    deps.releaseRepo.listBySeries(series.id),
    deps.queueRepo.listBySeriesWithContext(series.id),
    loadAirDates(deps.aniList, deps.logger, series),
  ]);
  return buildEpisodeList(rows, releases, series.episodesTotal, {
    seriesId: series.id,
    monitored: series.monitored,
    season: series.seasonIndex,
    airDates,
    downloads,
    // T10.1 state, so a season whose count AniList does not know keeps the episodes it is about
    // to have on the list instead of stopping at the last release (T9.10 rule 4).
    airingStatus: series.airingStatus,
    nextEpisodeNumber: series.nextEpisodeNumber,
    // T20.1: the screen's clock, read here so the builder stays pure.
    now: new Date().toISOString(),
    // T47 + spec 58: the persisted verdict resolved against each file's current identity (empty
    // when no file was verified; a legacy row without verdict stays `unverified`, never `ready`).
    playerVerdicts: playerVerdictsOf(deps.config, rows),
  });
};

/**
 * Relations for the detail screen (task T9.3). Metadata is best-effort: a missing/outage call
 * yields `[]` so the series payload (and its episodes) still answers 200. The library is small,
 * so `list()` is a cheap way to mark the related entries the user already tracks.
 */
export const resolveRelations = async (
  deps: SeriesReadDeps,
  series: Series,
): Promise<SeriesRelationDto[]> => {
  // A row adopted without AniList has no entry to relate to (and no request worth spending).
  if (isPendingAnilistId(series.anilistId)) return [];
  let media: AnimeMetadata | null;
  try {
    media = await deps.aniList.getById(series.anilistId);
  } catch (error) {
    deps.logger.warn(
      `could not load AniList relations for series ${series.id}: ${describe(error)}`,
    );
    return [];
  }
  if (media === null) return [];

  const tracked = new Map((await deps.seriesRepo.list()).map((row) => [row.anilistId, row.id]));
  return media.relations.map((relation) =>
    toSeriesRelationDto(relation, tracked.get(relation.anilistId) ?? null),
  );
};

/**
 * The persisted player verdict of every file row, resolved against the file's current identity
 * (spec 58), read once per list so a row costs no probe. A row without a file or without a valid
 * verdict contributes nothing — `unverified` must stay distinct from both `ready` and a failure.
 */
const playerVerdictsOf = (
  config: Pick<AppConfig, 'libraryPath' | 'playerEnabled' | 'playerUrl'>,
  rows: readonly Episode[],
): Map<number, PlayerFileVerdict> => {
  const verdicts = new Map<number, PlayerFileVerdict>();
  for (const row of rows) {
    if (!row.hasFile || row.file === null) continue;
    const verdict = resolveStoredFileVerdict(row.file, config);
    if (verdict !== null) verdicts.set(row.number, verdict);
  }
  return verdicts;
};

/**
 * AniList's airing schedule for the series, or `{}` on any failure. One call per listing (the
 * client caches it for 30 minutes) — never one per episode or per row, and an AniList outage
 * degrades the dates to `null` instead of failing the episode list.
 */
const loadAirDates = async (
  aniList: AniListPort,
  logger: Logger,
  series: Series,
): Promise<Record<number, string>> => {
  if (isPendingAnilistId(series.anilistId)) return {};
  try {
    const media = await aniList.getById(series.anilistId);
    return media?.airDates ?? {};
  } catch (error) {
    logger.warn(`could not load AniList air dates for series ${series.id}: ${describe(error)}`);
    return {};
  }
};
