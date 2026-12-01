/** Planning helpers of the automatic grab (T10.5): report sinks and the per-run episode grouping. */
import type { Series } from '../db/types.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import type {
  AiringScanDueDto,
  AiringScanGrabFailureDto,
  AiringScanGrabbedDto,
  AiringScanSkippedAutoDto,
} from './airing.dto.js';

/** The three report lists one run fills, threaded through the per-series helpers. */
export interface AttemptSink {
  grabbed: AiringScanGrabbedDto[];
  grabFailed: AiringScanGrabFailureDto[];
  skippedAuto: AiringScanSkippedAutoDto;
}

/** What one series' loop carries between episodes. */
export interface EpisodeContext {
  series: Series;
  rows: readonly ReleaseDto[];
  refreshFailed: boolean;
  sink: AttemptSink;
  tally: { queued: number; attempted: number };
}

/** The episodes of one run, grouped by series and ordered by episode ascending (rule 4). */
export const groupBySeries = (due: readonly AiringScanDueDto[]): Map<number, number[]> => {
  const grouped = new Map<number, number[]>();
  for (const row of due) {
    const episodes = grouped.get(row.seriesId);
    if (episodes === undefined) grouped.set(row.seriesId, [row.episode]);
    else episodes.push(row.episode);
  }
  for (const episodes of grouped.values()) episodes.sort((left, right) => left - right);
  return grouped;
};

export const keyOf = (seriesId: number, episode: number): string => `${seriesId}:${episode}`;
