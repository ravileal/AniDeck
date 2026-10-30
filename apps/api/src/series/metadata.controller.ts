import { Controller, Get, Inject, Query } from '@nestjs/common';
import { DEFAULT_SEARCH_LIMIT } from '../metadata/index.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';

/** The web app's add dialog asks for 10 results (task T2.2 / contracts `GET /metadata/search`). */
export const METADATA_SEARCH_LIMIT = DEFAULT_SEARCH_LIMIT;

/**
 * `GET /api/v1/metadata/search?q=` — a thin AniList passthrough. Caching and rate limiting belong
 * to the T2.1 client, so this route adds nothing but the tighter page size.
 */
@Controller('api/v1/metadata')
export class MetadataController {
  constructor(@Inject(ANILIST_CLIENT) private readonly aniList: AniListPort) {}

  @Get('search')
  search(@Query('q') query: string | undefined) {
    return this.aniList.search(query ?? '', METADATA_SEARCH_LIMIT);
  }
}
