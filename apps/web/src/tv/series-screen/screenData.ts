import {
  airingLabel,
  formatLabel,
  genreChips,
  nextEpisodeLabel,
  scoreBadge,
} from '../seriesNavigation';
import type { SeriesSituation } from '../seriesNavigation';
import type { TvSeriesDetail } from '../tvSeriesApi';
import type { TvChip } from '../tvSeriesScreen';

/**
 * Everything the left column and the season's ring read out of the season, as values instead of
 * expressions inside the render (T85, onda 5).
 *
 * The screen used to compute the banner, the title, the eyebrow, the next airing, the genre chips,
 * the score and the hint in the middle of a 1 051-line component. None of them is state: they are
 * one reading of `series` plus the ring's position, so they live here and are asserted directly.
 */

/** The prefix of a situation chip's key; the rest is the `SeriesSituation` it means. */
export const SITUATION_PREFIX = 'situation:';

/** What the paint of one season derives from the api's answer, in one object. */
export interface SeriesPaint {
  /** The banner AniList gave, else the cover — `null` while the season is unread. */
  backdrop: string | null;
  /** The title on the line, `Série` before the read lands. */
  title: string;
  /** `Série`, or `TV · Em exibição` — the format and the airing status, joined when both exist. */
  eyebrow: string;
  /** `Próximo: EP 8 · sexta, 13:53`, in the device's calendar, or `null` with no next airing. */
  nextEpisode: string | null;
  /** At most four genre chips, in AniList order and without repeats. */
  genres: string[];
  /** `★ 8.1`, or `null` when AniList has no score. */
  score: string | null;
}

/**
 * One season, as the screen paints it. A `null` season is the pre-read screen: the placeholder
 * title, no art, no facts — never a blank line where the api has not answered yet.
 */
export function seriesPaint(series: TvSeriesDetail | null): SeriesPaint {
  if (series === null) {
    return {
      backdrop: null,
      title: 'Série',
      eyebrow: 'Série',
      nextEpisode: null,
      genres: [],
      score: null,
    };
  }
  const eyebrow = [formatLabel(series.format), airingLabel(series.airingStatus)]
    .filter((part): part is string => part !== null)
    .join(' · ');
  return {
    backdrop: series.bannerImage ?? series.coverImage,
    title: series.titleRomaji ?? 'Série',
    eyebrow,
    nextEpisode: nextEpisodeLabel(series),
    genres: genreChips(series.genres),
    score: scoreBadge(series.averageScore),
  };
}

/** The situation a chip's key names. The chips are built from `SERIES_SITUATIONS`, so it is exact. */
export function situationOfChip(chip: TvChip): SeriesSituation {
  return chip.key.slice(SITUATION_PREFIX.length) as SeriesSituation;
}

/**
 * The situation the ring names when it stands at `index` of the chips row, or `null` when that stop
 * holds no chip (the row is still measured before the season lands).
 */
export function situationAt(chips: readonly TvChip[], index: number): SeriesSituation | null {
  const chip = chips[index];
  return chip === undefined ? null : situationOfChip(chip);
}

/**
 * Where each row sits in the ring: the map the season is painted from. Built in one pass over the
 * rows, so two rows can never disagree about the index of the same key.
 */
export function stopIndexOf(rows: readonly { key: string }[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  rows.forEach((row) => map.set(row.key, map.size));
  return map;
}

/**
 * The sentence under the chips: the removal stop explains itself, a focused chip its own situation,
 * and the untouched column the one instruction left on the screen.
 */
export function chipHint(removeStopFocused: boolean, focusedChip: TvChip | null): string {
  if (removeStopFocused) return 'tira a série da biblioteca; os arquivos ficam no disco';
  return focusedChip?.description ?? 'escolha uma situação para o tracker';
}
