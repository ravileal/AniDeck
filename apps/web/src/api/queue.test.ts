import { describe, expect, it } from 'vitest';
import { queueIndexerLabel, queueTimelineTime } from './queue';

/**
 * T9.12 presentation helpers used by the queue row: the indexer badge name and the local `HH:MM`
 * of a timeline entry (the full ISO value stays in the element's `title`).
 */

describe('queueIndexerLabel', () => {
  it('capitalises the feed name', () => {
    expect(queueIndexerLabel('nyaa')).toBe('Nyaa');
    expect(queueIndexerLabel('tokyotosho')).toBe('Tokyotosho');
  });

  it('leaves an empty name empty', () => {
    expect(queueIndexerLabel('')).toBe('');
  });
});

describe('queueTimelineTime', () => {
  it('formats a timestamp as HH:MM in local time', () => {
    const at = '2026-10-30T03:05:00.000Z';
    const date = new Date(at);
    const expected = `${String(date.getHours()).padStart(2, '0')}:${String(
      date.getMinutes(),
    ).padStart(2, '0')}`;

    expect(queueTimelineTime(at)).toBe(expected);
    expect(queueTimelineTime(at)).toMatch(/^\d{2}:\d{2}$/);
  });

  it('falls back to the raw value instead of printing NaN', () => {
    expect(queueTimelineTime('not-a-date')).toBe('not-a-date');
  });
});
