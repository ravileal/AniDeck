import { describe, expect, it } from 'vitest';
import type { DataTableColumn } from '@ravileal/ui';
import type { EpisodeDTO } from '../../api/types';
import { formatAirDate, showsAirDates } from '../components/airDate';
import { buildEpisodeColumns } from './episodeColumns';

/**
 * The `Lançamento` column.
 *
 * The measured defect: on a season nobody dated — a show imported without AniList and without a
 * dated schedule — the table still drew the column, 207 px of empty cells in a 1440 px window, and
 * two of those rows read `Lançamento futuro` with no date anywhere. The column is a fact of the
 * data now: drawn when a row can print a date, absent when none can, and sized by its content.
 */

const noop = (): void => undefined;

const handlers = (episodes: EpisodeDTO[]) => ({
  onDetails: noop,
  onGrab: noop,
  onOptions: noop,
  onMonitor: noop,
  onWatched: noop,
  onDeleteFile: noop,
  onArmDelete: noop,
  onCancel: noop,
  onRetry: noop,
  onRetryPrepare: noop,
  onJumpQueue: noop,
  onRemoveFromQueue: noop,
  busyKey: null,
  removingKey: null,
  removedKey: null,
  armedKey: null,
  progressFor: new Map<string, number>(),
  transferFor: new Map(),
  movie: false,
  finished: false,
  seriesTitle: 'Class de 2-banme ni Kawaii Onnanoko',
  episodes,
});

const episode = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 1,
  seriesId: 20,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: false,
  hasFile: false,
  watched: false,
  file: null,
  status: 'untracked',
  aired: false,
  download: null,
  pack: null,
  synthetic: true,
  progress: null,
  thumbUrl: null,
  playback: { state: 'no_file', reason: null },
  ...overrides,
});

const keys = (columns: DataTableColumn<EpisodeDTO>[]): string[] => columns.map((c) => c.key);

describe('buildEpisodeColumns — the air date column is not reserved for blanks', () => {
  it('draws no Lançamento column when every row of the season is undated', () => {
    // Nine undated rows is the measured series 20: E01–E09, no date on any of them.
    const episodes = Array.from({ length: 9 }, (_unused, index) => episode({ number: index + 1 }));

    expect(showsAirDates(episodes)).toBe(false);
    expect(keys(buildEpisodeColumns(handlers(episodes)))).not.toContain('airDate');
    expect(keys(buildEpisodeColumns(handlers(episodes)))).toEqual([
      'options',
      'number',
      'status',
      'action',
    ]);
  });

  it('draws it when one row has a date, and sizes it by its content', () => {
    const dated = episode({ number: 11, airDate: '2016-06-25T17:25:00.000Z' });

    expect(showsAirDates([dated])).toBe(true);
    const columns = buildEpisodeColumns(handlers([dated]));
    const column = columns.find((candidate) => candidate.key === 'airDate');

    expect(column).toBeDefined();
    // A percentage width is a content-driven hint: the browser gives the header its min-content
    // width and the other columns take the rest, instead of the 130/794 share (~207 px) it had.
    expect(column?.width).toBe('1%');
    expect(String(column?.width)).not.toMatch(/^\d+px$/);
    expect(column?.render?.(dated, 0)).toBe('26/06');
    // An undated row beside a dated one stays blank: a placeholder reads as a date that exists.
    expect(column?.render?.(episode({ number: 12 }), 1)).toBe('');
  });
});

describe('formatAirDate — the day belongs to Japan, not to UTC', () => {
  it('prints dd/MM in Asia/Tokyo, never the previous UTC day', () => {
    // Flying Witch E11: 02:25 JST on the 26th is 17:25 UTC on the 25th.
    expect(formatAirDate('2016-06-25T17:25:00.000Z')).toBe('26/06');
    // A premiere at 23:00 JST is 14:00 UTC, same day on both calendars.
    expect(formatAirDate('2026-03-12T14:00:00.000Z')).toBe('12/03');
    // 15:30 UTC is 00:30 JST the next day — the boundary the UTC formatter moved backwards.
    expect(formatAirDate('2018-10-05T15:30:00.000Z')).toBe('06/10');
  });

  it('answers an empty cell for an absent or unparseable date', () => {
    expect(formatAirDate(null)).toBe('');
    expect(formatAirDate('   ')).toBe('');
    expect(formatAirDate('not a date')).toBe('');
  });
});
