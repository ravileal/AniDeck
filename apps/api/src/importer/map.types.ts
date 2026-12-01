/** The input and output shapes of the torrent-file planner (`map.ts`). */

export interface ImportFile {
  readonly path: string;
  readonly size: number;
}

export interface PlanImportInput {
  readonly files: readonly ImportFile[];
  readonly seriesTitleRomaji: string;
  readonly season?: number;
  readonly episodeTitles?: Readonly<Record<number, string>>;
  /** Episode numbers parsed from the release title, used when the filenames carry none. */
  readonly parsedEpisodes?: readonly number[];
  readonly isSeasonPack: boolean;
  /**
   * Target root. Not part of the frozen T6.1 input shape, but the planner cannot build an absolute
   * `targetPath` without it; omitted means `.` and therefore a relative `targetPath`.
   */
  readonly libraryRoot?: string;
  /**
   * In-place mode (`ANIME_INPLACE=1`): the files were downloaded straight into the library, so
   * `targetPath` is the source path itself — nothing is renamed and no season folder is invented.
   */
  readonly keepSourceName?: boolean;
}

export interface PlannedEpisode {
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly episodeNumber: number;
  readonly title: string;
}

export type UnmatchedReason = 'not_video' | 'sample' | 'no_episode' | 'duplicate_episode';

export interface UnmatchedFile {
  readonly path: string;
  readonly reason: UnmatchedReason;
}

export interface ImportPlan {
  readonly seriesTitleRomaji: string;
  readonly season: number;
  readonly episodes: PlannedEpisode[];
  readonly unmatched: UnmatchedFile[];
  readonly warnings: string[];
}
