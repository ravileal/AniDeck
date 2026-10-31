import {
  BadGatewayException,
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { SeriesRepository } from '../db/ports.js';
import {
  AniListRequestError,
  AniListResponseError,
  AniListUnavailableError,
  DEFAULT_SEARCH_LIMIT,
} from '../metadata/index.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { AnimePreviewDto } from './series.dto.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';

/** The web app's add dialog asks for 10 results (task T2.2 / contracts `GET /metadata/search`). */
export const METADATA_SEARCH_LIMIT = DEFAULT_SEARCH_LIMIT;

/**
 * `GET /api/v1/metadata/search?q=` — a thin AniList passthrough. Caching and rate limiting belong
 * to the T2.1 client, so this route adds nothing but the tighter page size.
 *
 * `GET /api/v1/metadata/anilist/:id` (task T9.16) answers one entry plus the local series id when
 * the user already tracks it, so the preview screen knows whether to offer "add" or "open". The
 * repository lookup is a single indexed read; the AniList metadata itself is cached by T2.1.
 */
@Controller('api/v1/metadata')
export class MetadataController {
  constructor(
    @Inject(ANILIST_CLIENT) private readonly aniList: AniListPort,
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
  ) {}

  @Get('search')
  search(@Query('q') query: string | undefined) {
    return this.aniList.search(query ?? '', METADATA_SEARCH_LIMIT);
  }

  @Get('anilist/:id')
  async getAniListEntry(@Param('id') id: string): Promise<AnimePreviewDto> {
    const anilistId = parsePositiveInteger(id);

    let media: AnimeMetadata | null;
    try {
      media = await this.aniList.getById(anilistId);
    } catch (error) {
      if (
        error instanceof AniListUnavailableError ||
        error instanceof AniListRequestError ||
        error instanceof AniListResponseError
      ) {
        throw new BadGatewayException({ error: 'anilist_unavailable' });
      }
      throw error;
    }

    if (media === null) throw new NotFoundException({ error: 'anilist_not_found' });

    const tracked = await this.seriesRepo.findByAnilistId(anilistId);
    return { ...media, trackedSeriesId: tracked?.id ?? null };
  }
}

/** Positive integer path segment; `12abc` and `0` are both a 400, never an AniList call. */
const parsePositiveInteger = (raw: string): number => {
  if (!/^\d+$/.test(raw)) throw new BadRequestException({ error: 'invalid_id' });
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new BadRequestException({ error: 'invalid_id' });
  }
  return parsed;
};
