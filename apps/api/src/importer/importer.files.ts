/**
 * The file side of an import (T6.2, T47): which files the payload points at, what the episode rows
 * call them, and whether the player can open each one after placement.
 *
 * This is deliberately not the persistence half (`importer.recorder.ts`) nor the placement itself
 * (`ImporterCore`): every question here is answered by reading the filesystem or the `episodes`
 * table, never by writing either. The order of the import stays with `ImporterService`.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EPISODE_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository } from '../db/ports.js';
import { PLAYER_FILE_VERDICTS } from '../player/player.port.js';
import type { PlayerFileVerdictPort } from '../player/player.port.js';
import type { PlacedFile } from './copy.js';
import { describeVideoFile, listVideoFiles } from './files.service.js';
import type { ImportFile } from './map.types.js';

@Injectable()
export class ImportFiles {
  private readonly logger = new Logger(ImportFiles.name);

  constructor(
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    /**
     * T47: the player has to confirm it can open the files this import placed. Optional because a
     * stack without a player has nothing to confirm — absent means "nobody to ask", never "failed".
     */
    @Optional()
    @Inject(PLAYER_FILE_VERDICTS)
    private readonly fileVerdicts: PlayerFileVerdictPort | null = null,
  ) {}

  /** The plan's input files: a whole directory, or the single file the payload named. */
  async list(directory: string, file: string | null): Promise<ImportFile[]> {
    if (file === null) return listVideoFiles(directory);
    const described = await describeVideoFile(file);
    return described === null ? [] : [described];
  }

  /** Episode titles are the naming input; a missing/null title falls back in `naming.ts`. */
  async titles(seriesId: number, season: number): Promise<Record<number, string>> {
    const episodes = await this.episodes.listBySeries(seriesId, { season });
    const titles: Record<number, string> = {};
    for (const episode of episodes) {
      if (typeof episode.title === 'string' && episode.title.trim() !== '') {
        titles[episode.number] = episode.title;
      }
    }
    return titles;
  }

  /**
   * Asks the player to open every placed file and records the verdict (T47).
   *
   * This never fails the import: the download itself succeeded, and turning a player outage into a
   * failed download would throw away a good file and block the infohash for a problem that is not
   * the torrent's. The verdict is what the episode row reads — a file whose probe failed is
   * `player_unavailable` ("falha de preparo") with a reason and a retry, never `imported`.
   */
  async verify(placed: readonly PlacedFile[]): Promise<void> {
    if (this.fileVerdicts === null) return;
    for (const file of placed) {
      const verdict = await this.fileVerdicts.verifyLibraryFile(file.targetPath);
      if (verdict.ok) continue;
      this.logger.warn(
        `queue item file ${file.targetPath} is in place but the player could not open it: ${verdict.reason ?? 'unknown'} (episode ${file.episodeNumber})`,
      );
    }
  }
}
