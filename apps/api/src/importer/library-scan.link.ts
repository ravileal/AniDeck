import type { Logger } from '@nestjs/common';
import type { EpisodeRepository, QueueRepository } from '../db/ports.js';
import type { Episode, NewEpisodeFile, Series } from '../db/types.js';
import type { CandidateFile } from './library-scan.files.js';

/**
 * The write half of the library scan (T91): one file, one row.
 *
 * The scan decides *which* file is an episode; this class owns the row it becomes, so the rule
 * "the library never replaces a file the tracker already knows" lives in one place. The row is the
 * importer's own — `path` and `source_path` both the real path on disk and `method: 'none'`, because
 * nothing was moved, renamed or deleted — but it is written through `saveFileIfAbsent`, a
 * conditional insert: an import that finished between the scan's read and this call wins, and the
 * scan reports the file as `skipped` instead of overwriting the row's quality and queue link.
 */

/** What the scan does with one candidate file. `linked` means the row exists (or would, on a dry run). */
export type LinkOutcome = 'linked' | 'skipped';

/** One candidate file and the episode it resolved to. */
export interface LinkRequest {
  readonly series: Series;
  readonly season: number;
  readonly episodeNumber: number;
  readonly episode: Episode;
  readonly file: CandidateFile;
}

export class LibraryLinker {
  constructor(
    private readonly episodes: EpisodeRepository,
    private readonly queue: QueueRepository | null,
    private readonly logger: Logger,
  ) {}

  /**
   * Links one file to its episode, or says why not.
   *
   * `skipped` when the episode already has a file — from an earlier import, a previous scan, or an
   * import that landed while this run was walking. A dry run never writes and never creates: it
   * answers `linked` for a row it *would* have written, which is what the preview counts.
   */
  async link(request: LinkRequest, dryRun: boolean): Promise<LinkOutcome> {
    if (request.episode.file !== null) return 'skipped';
    if (dryRun) return 'linked';

    const saved = await this.episodes.saveFileIfAbsent(fileRow(request));
    if (!saved) return 'skipped';

    await this.episodes.setHasFile(request.episode.id, true);
    // T52: a scan can be what brings an episode back after a delete, so the removal stamp the
    // queue rows carry is cleared here too.
    await this.clearRemovalStamp(request.series.id, request.season, request.episodeNumber);
    return 'linked';
  }

  /**
   * Clears the "file removed" stamp of an episode the scan just brought back (T52), best effort.
   *
   * The stamp refuses the player's finished torrent of an episode whose library file was deleted;
   * with a file on disk again that is no longer true. A failure only costs a log line — the row is
   * already written, and the next scan or import clears it.
   */
  private async clearRemovalStamp(
    seriesId: number,
    season: number,
    episodeNumber: number,
  ): Promise<void> {
    if (this.queue === null) return;
    try {
      const cleared = await this.queue.clearEpisodeRemoved(seriesId, season, episodeNumber);
      if (cleared > 0) {
        this.logger.log(
          `episode ${episodeNumber} is back on disk: cleared the removal stamp of ${cleared} queue row(s)`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `could not clear the removal stamp of episode ${episodeNumber}: ${describe(error)}`,
      );
    }
  }
}

/** The `episode_files` row of a file that is already where it belongs. */
const fileRow = (request: LinkRequest): NewEpisodeFile => ({
  episodeId: request.episode.id,
  // The file is already where it belongs: the same path on both sides, so `file.removed`
  // and the translator both resolve to what is really on disk.
  path: request.file.path,
  sourcePath: request.file.path,
  method: 'none',
  size: request.file.size,
});

/** Message of an unknown thrown value, for the stamp cleanup's log line. */
const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
