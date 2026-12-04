import type { DataTableColumn } from '@ravileal/ui';
import type { EpisodeDTO } from '../../api/types';

/**
 * The episode's air date, and the column that shows it.
 *
 * Two rules live here because the series table, the status cell and the tests must read the same
 * clock and the same "is there a date at all" answer:
 *
 * - The day is **Japan's**, not UTC's. The api sends the Japanese broadcast (`airingAt`), so a
 *   02:25 JST premiere is 17:25 UTC the day before; formatted as UTC, `2016-06-25T17:25Z` printed
 *   `25/06` for an episode that aired on the 26th.
 * - The format is `dd/MM`: the column is a premiere day, not a timestamp, and the year on every
 *   cell is what made the column wide enough to waste 207 px.
 */

/** `dd/MM` in `Asia/Tokyo`; `null` and unparseable values answer an empty cell, never a placeholder. */
export const formatAirDate = (value: string | null): string => {
  if (value === null || value.trim() === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Asia/Tokyo',
  }).format(date);
};

/** `true` when the row can print a date; used where the cell text itself is not wanted. */
export const hasAirDate = (value: string | null): boolean => formatAirDate(value) !== '';

/** The label a future row wears when nobody can date it: an unknown date, not a promised launch. */
export const UNKNOWN_AIR_DATE_LABEL = 'Lançamento sem data';

/**
 * The `Lançamento` column, or nothing at all: a season whose every row answers `null` — a show
 * imported without AniList and without a dated schedule — used to keep a 207 px column of empty
 * cells at 1440 px. `width: '1%'` is the other half: when a date does exist the column takes its
 * header's own width instead of a 130/794 share of the table.
 */
export const airDateColumn = (show: boolean): DataTableColumn<EpisodeDTO>[] =>
  show
    ? [
        {
          key: 'airDate',
          header: 'Lançamento',
          width: '1%',
          align: 'center',
          render: (episode: EpisodeDTO) => formatAirDate(episode.airDate),
        },
      ]
    : [];

/** Whether a season draws that column at all: one dated row is enough, none means no column. */
export const showsAirDates = (episodes: readonly { airDate: string | null }[]): boolean =>
  episodes.some((episode) => hasAirDate(episode.airDate));
