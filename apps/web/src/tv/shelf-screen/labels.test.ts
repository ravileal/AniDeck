import { describe, expect, it } from 'vitest';
import {
  dayDistanceLabel,
  episodeCode,
  parseInstant,
  remainingLabel,
  watchedPercent,
} from './labels';

/**
 * The words on a card, with the clock handed in. The page's suite checks the two that a badge shows;
 * this pins the edges — a negative position, a duration nobody reported, an unparseable date — where
 * a `NaN` would reach the paint.
 */

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-13T12:00:00.000Z');

describe('episodeCode', () => {
  it('pads both numbers to two digits and grows past them', () => {
    expect(episodeCode(1, 7)).toBe('S01E07');
    expect(episodeCode(12, 3)).toBe('S12E03');
    expect(episodeCode(100, 1234)).toBe('S100E1234');
  });
});

describe('dayDistanceLabel', () => {
  it('names today, yesterday and tomorrow instead of counting one', () => {
    expect(dayDistanceLabel(NOW, NOW)).toBe('hoje');
    expect(dayDistanceLabel(NOW - 24 * HOUR, NOW)).toBe('ontem');
    expect(dayDistanceLabel(NOW + 24 * HOUR, NOW)).toBe('amanhã');
  });

  it('rounds to the nearest day in both directions', () => {
    expect(dayDistanceLabel(NOW + 20 * HOUR, NOW)).toBe('amanhã');
    expect(dayDistanceLabel(NOW - 5 * 24 * HOUR, NOW)).toBe('há 5 dias');
    expect(dayDistanceLabel(NOW + 6 * 24 * HOUR, NOW)).toBe('em 6 dias');
  });

  it('counts calendar days in the viewer timezone, not elapsed hours', () => {
    // Local wall-clock instants (month is 0-based): the same assertions in any timezone.
    // Yesterday late evening seen after midnight: 2h ago, but yesterday by the calendar.
    expect(
      dayDistanceLabel(new Date(2026, 10, 12, 23).getTime(), new Date(2026, 10, 13, 1).getTime()),
    ).toBe('ontem');
    // Today early morning seen at night: 22h ago, still today by the calendar.
    expect(
      dayDistanceLabel(new Date(2026, 10, 13, 1).getTime(), new Date(2026, 10, 13, 23).getTime()),
    ).toBe('hoje');
    // Today late evening seen in the morning: 22h ahead, but still today by the calendar.
    expect(
      dayDistanceLabel(new Date(2026, 10, 13, 23).getTime(), new Date(2026, 10, 13, 1).getTime()),
    ).toBe('hoje');
    // Tomorrow early morning seen tonight: 2h ahead, tomorrow by the calendar.
    expect(
      dayDistanceLabel(new Date(2026, 10, 14, 1).getTime(), new Date(2026, 10, 13, 23).getTime()),
    ).toBe('amanhã');
  });
});

describe('watchedPercent', () => {
  it('rounds the ratio and clamps it to 0–100', () => {
    expect(watchedPercent({ positionSeconds: 720, durationSeconds: 1440, watched: false })).toBe(
      50,
    );
    expect(watchedPercent({ positionSeconds: 1439, durationSeconds: 1440, watched: false })).toBe(
      100,
    );
    // A position past the end (a stale row) is 100%, not 140%.
    expect(watchedPercent({ positionSeconds: 2000, durationSeconds: 1440, watched: false })).toBe(
      100,
    );
    expect(watchedPercent({ positionSeconds: -30, durationSeconds: 1440, watched: false })).toBe(0);
  });

  it('answers 0 for a duration nobody reported, never NaN', () => {
    expect(watchedPercent({ positionSeconds: 30, durationSeconds: 0, watched: false })).toBe(0);
    expect(
      watchedPercent({ positionSeconds: 30, durationSeconds: Number.NaN, watched: false }),
    ).toBe(0);
  });
});

describe('remainingLabel', () => {
  it('counts minutes left, and says seconds under a minute', () => {
    expect(remainingLabel({ positionSeconds: 300, durationSeconds: 1440, watched: false })).toBe(
      'faltam 19 min',
    );
    expect(remainingLabel({ positionSeconds: 1380, durationSeconds: 1440, watched: false })).toBe(
      'faltam segundos',
    );
  });

  it('never counts below zero, even when the position overshoots the duration', () => {
    expect(remainingLabel({ positionSeconds: 2000, durationSeconds: 1440, watched: false })).toBe(
      'faltam segundos',
    );
  });
});

describe('parseInstant', () => {
  it('reads an ISO instant as ms and answers null for anything unusable', () => {
    expect(parseInstant('2026-11-13T12:00:00.000Z')).toBe(NOW);
    expect(parseInstant(null)).toBeNull();
    expect(parseInstant('not a date')).toBeNull();
  });
});
