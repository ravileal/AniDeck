import type { Episode, EpisodeFile } from '../db/types.js';
import type { EpisodeProgressDto } from '../progress/progress.dto.js';
import type { EpisodeDto, EpisodeFileDto, EpisodePackDto, EpisodeStatus } from './series.dto.js';

/**
 * Episode → DTO mapping (task T2.2, T9.17, T37 F5, T45).
 *
 * Split out of `series.mapper.ts` so the series shape and the episode shape are two small modules;
 * `series.mapper.ts` is the stable entry point that re-exports both. Repositories already return
 * camelCase domain objects, so this only re-shapes the row and keeps the response types disjoint
 * from the persistence layer.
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

/**
 * Preference order is the contract (T9.17): the persisted row wins, then AniList, then the release
 * date of the torrent that is already behind the episode.
 */
const airDateOf = (episode: Episode, context: EpisodeDtoContext): string | null =>
  episode.airDate ?? context.airDates?.[episode.number] ?? context.publishedAt ?? null;

/** The caller's derived status when it has one, else the one the row alone can support. */
const statusOf = (episode: Episode, status: EpisodeStatus | undefined): EpisodeStatus => {
  if (status !== undefined) return status;
  if (episode.hasFile) return 'imported';
  return episode.monitored ? 'ready' : 'untracked';
};

export const toEpisodeDto = (episode: Episode, context: EpisodeDtoContext = {}): EpisodeDto => ({
  id: episode.id,
  seriesId: episode.seriesId,
  season: episode.season,
  number: episode.number,
  title: episode.title,
  airDate: airDateOf(episode, context),
  monitored: episode.monitored,
  hasFile: episode.hasFile,
  // The manual marker only (T45). The enricher ORs the derived progress verdict on top, so this
  // stays a persistence fact instead of reading a clock or a progress table.
  watched: episode.watched === true,
  file: episode.file === null ? null : toEpisodeFileDto(episode.file),
  status: statusOf(episode, context.status),
  aired: context.aired ?? false,
  download: context.download ?? null,
  pack: context.pack ?? null,
  synthetic: false,
  progress: context.progress ?? null,
  thumbUrl: context.thumbUrl ?? null,
});
