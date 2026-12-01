import { join } from 'node:path';
import type { AppConfig } from '../config/config.js';
import type { SeriesRepository } from '../db/ports.js';
import type { NewSeries, Series } from '../db/types.js';
import { DuplicateAnilistIdError } from '../db/errors.js';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { EpisodeRepository } from '../db/ports.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { SeriesDeps } from './series.deps.js';
import { describe } from './series.errors.js';
import type { MediaAddedPayload } from './series.events.js';
import { mediaAddedKey } from './series.events.js';
import { deriveAiring } from './series.airing.js';
import type { AiringState } from './series.airing.js';
import type { CreateSeriesDto, SeriesDto } from './series.dto.js';
import { toSeriesDto } from './series.mapper.js';
import { publishBestEffort } from './series.publish.js';
import { resolveSeasonIndex } from './series.season.js';

/**
 * `POST /api/v1/series` (task T2.2), plus the T9.18 automatic download and the T20.2 add modes.
 *
 * The response is 201 as soon as the row, the episodes and `media.added` are durable: the
 * automatic download is launched in the background and **never** awaited. Indexer time therefore
 * is not part of the add, and a failed search/grab is logged, never surfaced as a failed add —
 * the series the user just created stays created.
 *
 * T9.15: identity before persistence — the season is an input of the row, never a later guess.
 * T10.1: airing state comes from the payload already in hand, so the add costs no extra AniList
 * call and persists the same derivation the T10.2 scan will refresh later.
 */

/** `format` is non-nullable in `series`; AniList may omit it for a freshly announced entry. */
export const UNKNOWN_FORMAT = 'UNKNOWN';

export type SeriesCreateDeps = Pick<
  SeriesDeps,
  'seriesRepo' | 'episodeRepo' | 'aniList' | 'publisher' | 'config' | 'downloadAll' | 'logger'
>;

/** The three switches the add resolves from the DTO, before any call. */
interface AddFlags {
  monitored: boolean;
  autoDownload: boolean;
  sweepBacklog: boolean;
}

/** Everything the persisted row is built from, besides the AniList payload. */
interface SeriesSeed extends AddFlags {
  rootFolder: string;
  seasonIndex: number;
  airing: AiringState;
}

const requireAnilistId = (value: number): number => {
  if (!Number.isInteger(value) || value < 1) {
    throw new BadRequestException('anilistId must be a positive integer');
  }
  return value;
};

/**
 * The add modes (T20.2): without a mode the T9.18 behaviour is unchanged — `monitored` and
 * `autoDownload` as sent (both defaulting to true), and the sweep follows `autoDownload`.
 * `future` follows the airing scan, so only `all` sweeps the backlog at add time.
 */
const addFlags = (input: CreateSeriesDto): AddFlags => {
  const autoDownload =
    input.mode === undefined ? (input.autoDownload ?? true) : input.mode !== 'none';
  return {
    monitored: input.mode === undefined ? (input.monitored ?? true) : input.mode !== 'none',
    autoDownload,
    sweepBacklog: input.mode === undefined ? autoDownload : input.mode === 'all',
  };
};

const resolveRootFolder = (
  config: AppConfig,
  rootFolder: string | undefined,
  media: AnimeMetadata,
): string => {
  const explicit = rootFolder?.trim();
  return explicit !== undefined && explicit !== ''
    ? explicit
    : join(config.libraryPath, media.titleRomaji);
};

/** The row the add persists: every field the add already holds, nothing fetched again. */
const newSeriesRow = (media: AnimeMetadata, seed: SeriesSeed): NewSeries => ({
  anilistId: media.anilistId,
  malId: media.malId,
  titleRomaji: media.titleRomaji,
  titleEnglish: media.titleEnglish,
  titleNative: media.titleNative,
  synonyms: media.synonyms,
  format: media.format ?? UNKNOWN_FORMAT,
  year: media.year,
  episodesTotal: media.episodesTotal,
  rootFolder: seed.rootFolder,
  monitored: seed.monitored,
  autoDownload: seed.autoDownload,
  coverImage: media.coverImage,
  // T37 F5: the wide artwork the TV series page paints, straight from the same payload.
  bannerImage: media.bannerImage,
  // The "Plex-like" info block: genre chips, the main studio and the score badge, from the
  // same AniList answer the add already holds.
  genres: media.genres ?? [],
  studios: media.studios ?? [],
  averageScore: media.averageScore ?? null,
  description: media.description ?? null,
  seasonIndex: seed.seasonIndex,
  airingStatus: seed.airing.airingStatus,
  nextEpisodeNumber: seed.airing.nextEpisodeNumber,
  nextEpisodeAt: seed.airing.nextEpisodeAt,
});

/** The unique index still wins the race the pre-check loses. */
const persistSeries = async (seriesRepo: SeriesRepository, row: NewSeries): Promise<Series> => {
  try {
    return await seriesRepo.create(row);
  } catch (error) {
    if (error instanceof DuplicateAnilistIdError) {
      throw new ConflictException({ error: 'already_tracked' });
    }
    throw error;
  }
};

const materialiseEpisodes = async (
  episodeRepo: EpisodeRepository,
  series: Series,
  episodesTotal: number | null,
  monitored: boolean,
): Promise<void> => {
  const total = Math.max(0, Math.trunc(episodesTotal ?? 0));
  if (total === 0) return;

  await episodeRepo.createMany(
    series.id,
    Array.from({ length: total }, (_unused, index) => ({
      season: series.seasonIndex,
      number: index + 1,
      title: null,
      airDate: null,
      monitored,
    })),
  );
};

export const createSeries = async (
  deps: SeriesCreateDeps,
  input: CreateSeriesDto,
): Promise<SeriesDto> => {
  const anilistId = requireAnilistId(input.anilistId);
  // Friendly 409 before spending an AniList call; the unique index still wins the race.
  if (await deps.seriesRepo.findByAnilistId(anilistId)) {
    throw new ConflictException({ error: 'already_tracked' });
  }

  const media = await deps.aniList.getById(anilistId);
  if (media === null) throw new NotFoundException({ error: 'anilist_not_found' });

  const flags = addFlags(input);
  const seed: SeriesSeed = {
    ...flags,
    rootFolder: resolveRootFolder(deps.config, input.rootFolder, media),
    seasonIndex: await resolveSeasonIndex(deps.aniList, media.anilistId),
    airing: deriveAiring(media),
  };
  const created = await persistSeries(deps.seriesRepo, newSeriesRow(media, seed));

  await materialiseEpisodes(deps.episodeRepo, created, media.episodesTotal, flags.monitored);

  await publishBestEffort<MediaAddedPayload>(deps.publisher, deps.logger, {
    topic: 'media.added',
    payload: {
      event: 'SeriesAdd',
      title: created.titleRomaji,
      series_id: created.id,
      anilist_id: created.anilistId,
      path: created.rootFolder,
    },
    idempotencyKey: mediaAddedKey(created.id),
  });

  // T9.18: the queue fills in the background; the add never waits for the indexers. T20.2:
  // `future` deliberately skips this sweep and leaves the backlog to the airing scan.
  if (flags.sweepBacklog) {
    void deps.downloadAll.run(created.id).catch((error: unknown) => {
      deps.logger.warn(`auto download for series ${created.id} failed: ${describe(error)}`);
    });
  }

  return toSeriesDto(created);
};
