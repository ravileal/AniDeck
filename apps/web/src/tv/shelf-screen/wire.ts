import type { EpisodeDTO, SeriesDTO } from '../../api/types';
import type { TvEpisode, TvEpisodeProgress, TvSeriesSummary } from '../tvSeriesApi';

/**
 * The api's rows as the screen reads them.
 *
 * Both normalisers exist for the same reason: the television paints two facts the desktop list
 * endpoints do not type — the banner F5 added to a series row and the `progress`/`thumbUrl` F5 reads
 * off an episode row. Reading them as `unknown` here means an api deployed *before* those columns
 * existed answers `null` instead of `undefined`, and no component has to guard the shape it paints.
 */

const optionalString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/** The series list's row: the desktop's `SeriesDTO` plus the banner F5 added. */
export const asTvSeries = (raw: SeriesDTO): TvSeriesSummary => ({
  ...raw,
  bannerImage: optionalString((raw as SeriesDTO & { bannerImage?: unknown }).bannerImage),
});

/** The episodes read, with the two F5 facts normalised (the api's list is typed without them). */
export const asTvEpisode = (raw: EpisodeDTO): TvEpisode => {
  const episode = raw as EpisodeDTO & { progress?: unknown; thumbUrl?: unknown };
  return {
    ...raw,
    progress: readProgress(episode.progress),
    thumbUrl: optionalString(episode.thumbUrl),
  };
};

/** `{ positionSeconds, durationSeconds, watched }` when the row carries all three, else `null`. */
export function readProgress(value: unknown): TvEpisodeProgress | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  const position = row['positionSeconds'];
  const duration = row['durationSeconds'];
  if (typeof position !== 'number' || typeof duration !== 'number') return null;
  return { positionSeconds: position, durationSeconds: duration, watched: row['watched'] === true };
}
