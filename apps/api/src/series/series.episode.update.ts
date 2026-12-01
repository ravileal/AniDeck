import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Series } from '../db/types.js';
import type { EpisodeDto } from './series.dto.js';
import { completeEpisodeList } from './series.read.js';
import type { SeriesReadDeps } from './series.read.js';

/**
 * `PATCH /api/v1/series/:id/episodes/:season/:number` (T20.1, T45) — the write half.
 *
 * Two independent flags share the route: `monitored` (the stopwatch that follows future releases)
 * and `watched` (the user's own "assistido" marker, which is not the same fact as "downloaded"). At
 * least one has to be present, and each value has to be a boolean.
 *
 * The row has to exist in the complete list the screen sees, so an out-of-season number is a 404
 * just like an unknown episode. A synthetic row has no persisted id — there is nothing to write and
 * the api never invents one — so it answers 409 `synthetic`. The updated row, re-read from the same
 * complete list, is the answer: the client never has to guess the derived status.
 *
 * Split out of `SeriesService` so the route's validation and its read-write-read flow are testable
 * without Nest; the service validates first, keeping the original 400-before-404 order.
 */

/** The two flags the route accepts; `undefined` means "not sent". */
export interface EpisodePatch {
  monitored?: unknown;
  watched?: unknown;
}

/** The same flags once validated, so the writer never has to re-check a type. */
export interface EpisodeFlagsPatch {
  monitored?: boolean;
  watched?: boolean;
}

/**
 * At least one boolean, and no value that is not a boolean. Returns the narrowed flags — the three
 * checks above are what make the narrowing true — so the caller validates and writes in one step.
 */
export const validateEpisodePatch = (patch: EpisodePatch): EpisodeFlagsPatch => {
  if (patch.monitored === undefined && patch.watched === undefined) {
    throw new BadRequestException('monitored or watched must be a boolean');
  }
  if (patch.monitored !== undefined && typeof patch.monitored !== 'boolean') {
    throw new BadRequestException('monitored must be a boolean');
  }
  if (patch.watched !== undefined && typeof patch.watched !== 'boolean') {
    throw new BadRequestException('watched must be a boolean');
  }

  const flags: EpisodeFlagsPatch = {};
  if (typeof patch.monitored === 'boolean') flags.monitored = patch.monitored;
  if (typeof patch.watched === 'boolean') flags.watched = patch.watched;
  return flags;
};

const findRow = (episodes: readonly EpisodeDto[], season: number, number: number) =>
  episodes.find((episode) => episode.season === season && episode.number === number);

/** Writes the flags on the persisted row and answers it, re-read from the same list. */
export const writeEpisodeFlags = async (
  deps: SeriesReadDeps,
  series: Series,
  season: number,
  number: number,
  patch: EpisodeFlagsPatch,
): Promise<EpisodeDto> => {
  const before = await completeEpisodeList(deps, series);
  const row = findRow(before, season, number);
  if (row === undefined) throw new NotFoundException({ error: 'not_found' });
  if (row.id === null) throw new ConflictException({ error: 'synthetic' });

  if (patch.monitored !== undefined) {
    await deps.episodeRepo.setMonitored(row.id, patch.monitored);
  }
  if (patch.watched !== undefined) {
    await deps.episodeRepo.setWatched(row.id, patch.watched);
  }

  const after = await completeEpisodeList(deps, series);
  const updated = findRow(after, season, number);
  if (updated === undefined) throw new NotFoundException({ error: 'not_found' });
  return updated;
};
