import type { Logger } from '@nestjs/common';
import { normalizeTitle } from '@ravileal/anime-tracker-indexers';
import { DuplicateAnilistIdError } from '../db/errors.js';
import type { SeriesRepository } from '../db/ports.js';
import type { NewSeries, Series } from '../db/types.js';
import type { AnimeMetadata } from '../metadata/index.js';
import { pendingAnilistId } from '../series/series.identity.js';
import type { AniListPort } from '../series/series.providers.js';
import { pickMetadataCandidate } from './library-scan.adopt.rules.js';

/**
 * Adoption of one library folder into a series: the write half of `adopt: true`.
 *
 * The scan decides *which* folder is adoptable (no series answers it) and keeps the naming rules
 * for files; this class owns the row. Three properties it has to keep:
 *
 *   - **The add path's own metadata.** AniList is asked through the same `AniListPort` the add flow
 *     uses (`ANILIST_CLIENT`), with the folder name as the query, and an answer is used only when
 *     one of its titles *is* that name.
 *   - **Degrade, never abort.** No client, an unreachable/rate-limited client or a name AniList
 *     does not know all mean the same thing: the series is created from the folder name and marked
 *     metadata-pending (see `series.identity.ts` for the negative id that carries the marker).
 *   - **One row per show.** The caller's title match, AniList's own entry and the unique index are
 *     the three guards against a second row for the same series.
 */

/** An adopted series' `format` when AniList could not describe it (the add path's `UNKNOWN`). */
export const ADOPTED_FORMAT = 'UNKNOWN';

/** How many AniList candidates one folder considers (the client's own search default). */
const ADOPTION_SEARCH_LIMIT = 10;

export interface AdoptionOptions {
  /** Nothing is written; the row comes back as a stand-in with `previewId`. */
  readonly dryRun: boolean;
  /** Stand-in id for the dry-run row, so two previews never share an episode claim. */
  readonly previewId: number;
}

export interface AdoptionOutcome {
  readonly series: Series;
  /** `true` when the row was created without AniList's answer. */
  readonly metadataPending: boolean;
}

export class LibraryAdoption {
  constructor(
    private readonly series: SeriesRepository,
    private readonly aniList: AniListPort | null,
    private readonly logger: Logger,
  ) {}

  /**
   * The series `folder` becomes, or `null` when the row could not be written at all (the caller
   * then reports the folder's original refusal instead of a silent success).
   */
  async adopt(
    folder: { name: string; path: string },
    title: string,
    options: AdoptionOptions,
  ): Promise<AdoptionOutcome | null> {
    const media = await this.metadataFor(title);
    // AniList named an entry the tracker already carries (a folder typed differently from the
    // stored title): the files belong to that row, not to a second one.
    const tracked = await this.trackedSeries(media);
    if (tracked !== null) return { series: tracked, metadataPending: false };

    const row = adoptedSeriesRow(folder.path, title, media);
    if (options.dryRun) {
      return { series: previewSeries(row, options.previewId), metadataPending: media === null };
    }

    const created = await this.persist(folder, row);
    if (created === null) return null;
    return { series: created, metadataPending: media === null };
  }

  /** The row AniList named, when the tracker already carries it. */
  private async trackedSeries(media: AnimeMetadata | null): Promise<Series | null> {
    return media === null ? null : this.series.findByAnilistId(media.anilistId);
  }

  /** The insert, with the two ways it can lose to a row that already exists. */
  private async persist(
    folder: { name: string; path: string },
    row: NewSeries,
  ): Promise<Series | null> {
    try {
      return await this.series.create(row);
    } catch (error) {
      // The unique index lost a race (two scans at once): the row exists, so the folder has a home.
      if (error instanceof DuplicateAnilistIdError) {
        const existing = await this.series.findByAnilistId(row.anilistId);
        if (existing !== null) return existing;
      }
      this.logger.warn(`could not adopt ${folder.path} as a series: ${describe(error)}`);
      return null;
    }
  }

  /**
   * AniList's answer for a folder name, or `null`. Every failure is a log line, never a throw: a
   * metadata outage must cost the folder its artwork, not its registration.
   */
  private async metadataFor(title: string): Promise<AnimeMetadata | null> {
    if (this.aniList === null) return null;
    try {
      return pickMetadataCandidate(title, await this.aniList.search(title, ADOPTION_SEARCH_LIMIT));
    } catch (error) {
      this.logger.warn(
        `AniList could not describe "${title}", adopting it with the folder name: ${describe(error)}`,
      );
      return null;
    }
  }
}

/**
 * The `NewSeries` an adopted folder becomes, from AniList's payload when there is one.
 *
 * `monitored` and `autoDownload` are both `false`: registering a library must never launch a search
 * or a download, and the user turns monitoring on per series. The folder name is added as a synonym
 * whenever it differs from every stored title, so the series always answers for its own folder on
 * the next scan even if AniList renames the entry later.
 */
const adoptedSeriesRow = (
  rootFolder: string,
  title: string,
  media: AnimeMetadata | null,
): NewSeries => {
  const base: NewSeries =
    media === null
      ? {
          anilistId: pendingAnilistId(title),
          titleRomaji: title,
          format: ADOPTED_FORMAT,
          rootFolder,
        }
      : {
          anilistId: media.anilistId,
          malId: media.malId,
          titleRomaji: media.titleRomaji,
          titleEnglish: media.titleEnglish,
          titleNative: media.titleNative,
          synonyms: media.synonyms,
          format: media.format ?? ADOPTED_FORMAT,
          year: media.year,
          episodesTotal: media.episodesTotal,
          rootFolder,
          coverImage: media.coverImage,
          bannerImage: media.bannerImage,
          // Already optional on `NewSeries`; an absent fact stays absent instead of becoming a
          // fabricated empty one.
          genres: media.genres,
          studios: media.studios,
          averageScore: media.averageScore,
          description: media.description,
        };

  const aliases = base.synonyms ?? [];
  const folderKey = normalizeTitle(title);
  const known = aliases.some((alias) => normalizeTitle(alias) === folderKey);
  return {
    ...base,
    synonyms: known ? aliases : [...aliases, title],
    monitored: false,
    autoDownload: false,
    seasonIndex: 1,
  };
};

/** `null` for a fact the row does not carry, without a branch per field. */
const orNull = <T>(value: T | null | undefined): T | null => value ?? null;

/** The stand-in row a dry run works with: a negative id, never written and never looked up. */
const previewSeries = (row: NewSeries, id: number): Series => ({
  id,
  anilistId: row.anilistId,
  malId: orNull(row.malId),
  titleRomaji: row.titleRomaji,
  titleEnglish: orNull(row.titleEnglish),
  titleNative: orNull(row.titleNative),
  synonyms: row.synonyms ?? [],
  format: row.format,
  year: orNull(row.year),
  episodesTotal: orNull(row.episodesTotal),
  rootFolder: row.rootFolder,
  monitored: row.monitored ?? false,
  autoDownload: row.autoDownload ?? false,
  coverImage: orNull(row.coverImage),
  seasonIndex: row.seasonIndex ?? 1,
  scoreProfile: null,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: new Date().toISOString(),
});

/** Message of an unknown thrown value, for the adoption's log line. */
const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
