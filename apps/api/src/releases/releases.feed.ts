import { Inject, Injectable, Logger } from '@nestjs/common';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { RELEASE_REPOSITORY } from '../db/nest.providers.js';
import type { ReleaseRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import { isDeadRelease } from '../series/series.selection.js';
import { ReleaseDescriptionsService } from './release-descriptions.service.js';
import type { ReleaseDto } from './releases.dto.js';
import { PackFileDecorator } from './releases.files.js';
import { toReleaseDto } from './releases.mapper.js';
import { keepForEpisode, keepForSeriesTitle } from './releases.query.js';
import { ReleaseRepricer } from './releases.reprice.js';

/**
 * What a feed read answers with: the query's season and episode. The season is a default, not a
 * filter — a series owns one tracked season (T9.15), so an absent one means the series'.
 */
export interface ReleaseReadOptions {
  season?: number;
  episode?: number;
}

/** Query options of `GET /api/v1/series/:id/releases` once the controller has parsed them. */
export interface ListReleasesOptions extends ReleaseReadOptions {
  /** `false` answers from the database only and never calls the search port. */
  refresh: boolean;
}

/**
 * The stored-row half of the releases routes: reprice under the running rule, keep what this
 * series may serve, decorate the packs and map them to the DTO.
 *
 * It is the second half of the endpoint — the search half is `releases.refresh.ts` — and it never
 * touches an indexer: `refresh=false` and the airing pick both read exactly what this answers.
 *
 * Two gates run before anything is served and they are not the same statement (T19.1): the title
 * gate is identity (a row that names another show is not an option for this series at all, while a
 * rejected camrip still is), and the dead-row gate is liveness (a stored row with zero seeders is
 * never served — grabbing it parks the client at 0 peers forever, T23.1).
 *
 * The pack decoration is stateless and used only here, so this class builds it instead of injecting
 * a provider for one call.
 */
@Injectable()
export class ReleaseFeed {
  private readonly packFiles: PackFileDecorator;

  constructor(
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(ReleaseRepricer) private readonly repricer: ReleaseRepricer,
    @Inject(ReleaseDescriptionsService) private readonly descriptions: ReleaseDescriptionsService,
  ) {
    this.packFiles = new PackFileDecorator(descriptions, new Logger(ReleaseFeed.name));
  }

  /** Whether the series has any stored row: the first guard of the refresh (T14.3). */
  async hasStored(seriesId: number): Promise<boolean> {
    return (await this.releases.listBySeries(seriesId)).length > 0;
  }

  async read(
    series: Series,
    options: ReleaseReadOptions,
    profile: SeriesScoreProfile,
  ): Promise<ReleaseDto[]> {
    const season = options.season ?? series.seasonIndex;

    // The read path reprices before it answers (T18.6): a stored row keeps the tuple of the rule
    // generation that wrote it otherwise, and `?refresh=false` / the airing pick would serve it.
    // The pass is cache-only, so a refresh=false read still never touches an indexer.
    await this.repricer.reprice(series, profile, { season, ...episodeScope(options.episode) });

    const releases = await this.releases.listBySeries(series.id);
    const served = keepForSeriesTitle(releases, profile.aliases).filter(
      (release) => keepForEpisode(release.parsed, options.episode) && !isDeadRelease(release),
    );
    const files = await this.packFiles.decorate(served, options.episode, season);
    return served.map((release) => {
      const pack = files.get(release.id) ?? null;
      return toReleaseDto(release, pack?.name ?? null, pack?.size ?? null);
    });
  }
}

/** The optional episode of a read, absent (not `undefined`) when the query named none. */
const episodeScope = (episode: number | undefined): { episode?: number } =>
  episode === undefined ? {} : { episode };
