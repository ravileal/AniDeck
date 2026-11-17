import { filterTitleAliases } from '@ravileal/anime-tracker-indexers';
import type { Episode, EpisodeFile, Series } from '../db/types.js';
import type { AnimeRelation } from '../metadata/index.js';
import type { EpisodeProgressDto } from '../progress/progress.dto.js';
import type {
  EpisodeDto,
  EpisodeFileDto,
  EpisodePackDto,
  EpisodeStatus,
  SeriesDto,
  SeriesRelationDto,
} from './series.dto.js';

/**
 * Domain → DTO mapping (task T2.2). Repositories already return camelCase domain objects, so this
 * only re-shapes episode files and keeps the response types disjoint from the persistence layer.
 *
 * `SeriesDTO.synonyms` is the display/scoring alias subset (T9.3): romaji and english already have
 * first-class fields, so the persisted raw AniList list is filtered down to abbreviations and
 * near-variants. Persistence keeps the raw list untouched.
 */

export const toEpisodeFileDto = (file: EpisodeFile): EpisodeFileDto => ({
  id: file.id,
  episodeId: file.episodeId,
  path: file.path,
  size: file.size,
  quality: file.quality,
  releaseGroup: file.releaseGroup,
  importedAt: file.importedAt,
});

/**
 * Episode-level facts the row cannot carry: the AniList schedule, the release date of the torrent
 * behind the download, the derived status and its pack position (task T9.17).
 */
export interface EpisodeDtoContext {
  /** `episode number → ISO-8601 UTC`, from `AniList.getById(...).airDates`. */
  airDates?: Record<number, string>;
  /** `publishedAt` of the release behind the episode's covering download, when there is one. */
  publishedAt?: string | null;
  status?: EpisodeStatus;
  /**
   * Whether the episode has aired (T26.1), computed by the list builder — the only place that owns
   * the clock. Absent answers `false`, the same answer `isAired` gives for an unknown date: a caller
   * that never dated the row must not claim the episode went out.
   */
  aired?: boolean;
  /** The covering queue row, already selected by the episode-list builder (T20.1). */
  download?: EpisodeDto['download'];
  pack?: EpisodePackDto | null;
  /** Stored playback progress, already derived by the progress layer (T37 F5). */
  progress?: EpisodeProgressDto | null;
  /** Absolute player thumbnail URL, resolved by the progress layer (T37 F5). */
  thumbUrl?: string | null;
}

export const toEpisodeDto = (episode: Episode, context: EpisodeDtoContext = {}): EpisodeDto => ({
  id: episode.id,
  seriesId: episode.seriesId,
  season: episode.season,
  number: episode.number,
  title: episode.title,
  // Preference order is the contract (T9.17): the persisted row wins, then AniList, then the
  // release date of the torrent that is already behind the episode.
  airDate: episode.airDate ?? context.airDates?.[episode.number] ?? context.publishedAt ?? null,
  monitored: episode.monitored,
  hasFile: episode.hasFile,
  // The manual marker only (T45). The enricher ORs the derived progress verdict on top, so this
  // stays a persistence fact instead of reading a clock or a progress table.
  watched: episode.watched === true,
  file: episode.file === null ? null : toEpisodeFileDto(episode.file),
  status:
    context.status ?? (episode.hasFile ? 'imported' : episode.monitored ? 'ready' : 'untracked'),
  aired: context.aired ?? false,
  download: context.download ?? null,
  pack: context.pack ?? null,
  synthetic: false,
  progress: context.progress ?? null,
  thumbUrl: context.thumbUrl ?? null,
});

const titleKeys = (series: Series): Set<string> => {
  const keys = new Set<string>();
  for (const title of [series.titleRomaji, series.titleEnglish, series.titleNative]) {
    const key = title?.trim().toLowerCase() ?? '';
    if (key !== '') keys.add(key);
  }
  return keys;
};

export const toSeriesDto = (series: Series): SeriesDto => {
  const keys = titleKeys(series);
  return {
    id: series.id,
    anilistId: series.anilistId,
    malId: series.malId,
    titleRomaji: series.titleRomaji,
    titleEnglish: series.titleEnglish,
    titleNative: series.titleNative,
    synonyms: filterTitleAliases(
      series.titleRomaji,
      series.titleEnglish,
      series.synonyms,
      series.titleNative,
    ).filter((alias) => !keys.has(alias.toLowerCase())),
    format: series.format,
    year: series.year,
    episodesTotal: series.episodesTotal,
    season: series.seasonIndex,
    rootFolder: series.rootFolder,
    monitored: series.monitored,
    autoDownload: series.autoDownload,
    coverImage: series.coverImage,
    bannerImage: series.bannerImage ?? null,
    genres: series.genres ?? [],
    description: series.description ?? null,
    descriptionPt: series.descriptionPt ?? null,
    studios: series.studios ?? [],
    averageScore: series.averageScore ?? null,
    airingStatus: series.airingStatus,
    nextEpisodeNumber: series.nextEpisodeNumber,
    nextEpisodeAt: series.nextEpisodeAt,
    createdAt: series.createdAt,
  };
};

export const toSeriesRelationDto = (
  relation: AnimeRelation,
  trackedSeriesId: number | null,
): SeriesRelationDto => ({
  relationType: relation.relationType,
  anilistId: relation.anilistId,
  titleRomaji: relation.titleRomaji,
  titleEnglish: relation.titleEnglish,
  format: relation.format,
  year: relation.year,
  coverImage: relation.coverImage,
  trackedSeriesId,
});
