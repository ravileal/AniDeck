import type { ReleaseDescription, SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { EpisodeRepository } from '../db/ports.js';
import type { Release, Series } from '../db/types.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { isEpisodicFormat } from '../series/series.format.js';
import type { EpisodePreviewDto } from '../series/series.scoring.dto.js';
import { firstEpisodeWithoutFile } from '../series/series.selection.js';
import { buildEpisodePreview } from './scoring.preview.js';

/**
 * The per-episode block both preview routes answer (task T14.2): global rules and the series
 * override share it, so the two screens can never disagree about what the automatic download
 * would grab.
 *
 * `null` for a format with no episodes (a film): there is no episode to choose, and inventing one
 * would be a preview of a decision the download never takes.
 *
 * The unnamed episode is the one the automatic download would act on next — the lowest without a
 * file on the same complete episode list the download walks (`buildEpisodeList`), so the screen
 * opens on a real decision. When every episode already has a file the choice falls back to episode
 * 1: the preview still measures the rules, it just stops claiming to be "next".
 */
export const resolveEpisodePreview = async (input: {
  series: Series;
  candidate: SeriesScoreProfile;
  /** The episode the client asked about; `undefined` means "the next one without a file". */
  requestedEpisode: number | undefined;
  releases: readonly Release[];
  descriptions: ReadonlyMap<string, ReleaseDescription>;
  episodes: EpisodeRepository;
}): Promise<EpisodePreviewDto | null> => {
  const { series, candidate, requestedEpisode, releases, descriptions, episodes } = input;
  if (!isEpisodicFormat(series.format)) return null;

  const episode = requestedEpisode ?? (await nextEpisodeWithoutFile(series, releases, episodes));

  return buildEpisodePreview(releases, candidate, {
    episode,
    season: series.seasonIndex,
    descriptions,
  });
};

/** The lowest episode of the season without a file, or 1 when the season is complete. */
const nextEpisodeWithoutFile = async (
  series: Series,
  releases: readonly Release[],
  episodes: EpisodeRepository,
): Promise<number> => {
  const rows = await episodes.listBySeries(series.id);
  const list = buildEpisodeList(rows, releases, series.episodesTotal, {
    seriesId: series.id,
    monitored: series.monitored,
    season: series.seasonIndex,
  });
  return firstEpisodeWithoutFile(list) ?? 1;
};
