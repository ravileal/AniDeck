import { describe, expect, it } from 'vitest';
import type { QueueItemDTO } from '../../api/types';
import { queueRowFixture as queueRow } from '../../../test/seriesFixtures';
import { seasonQueueSignature } from './seasonStream';

/**
 * The signature the season read compares frames by: which rows of this season it sees and which
 * fields of them. A frame whose rows differ only in the bookkeeping the api re-stamps must not buy
 * a read, so those fields are deliberately absent from the comparison.
 */

const signature = (rows: QueueItemDTO[] | null, season = 1): string | null =>
  seasonQueueSignature(rows, 7, season);

describe('the season signature', () => {
  it('answers null while no frame has arrived', () => {
    // No frame is no opinion: the screen must not ask for a read before the stream has spoken.
    expect(signature(null)).toBeNull();
  });

  it('answers an empty string when this season has no row', () => {
    // "Nothing queued for this season" is an answer and different from "the stream has not spoken".
    expect(signature([queueRow({ season: 2 })])).toBe('');
    expect(signature([queueRow({ seriesId: 8 })])).toBe('');
  });

  it('answers the same signature whatever order the list arrives in', () => {
    // The api builds the list; a reorder is not a change of the season.
    const first = queueRow({ id: 'a', state: 'downloading', phase: 'downloading' });
    const second = queueRow({ id: 'b', state: 'failed', phase: 'failed' });
    expect(signature([first, second])).toBe(signature([second, first]));
  });

  it('moves when the row status changes', () => {
    // The badge and the verbs are drawn from the status, so a status change is a change to paint.
    const base = queueRow({ state: 'downloading', phase: 'downloading' });
    expect(signature([queueRow({ ...base, state: 'failed' })])).not.toBe(signature([base]));
  });

  it('moves when the derived phase changes', () => {
    // `phase` is what the row renders while `state` still reads `downloading`.
    const base = queueRow({ state: 'downloading', phase: 'downloading' });
    expect(signature([queueRow({ ...base, phase: 'queued' })])).not.toBe(signature([base]));
  });

  it('moves when a preparation error appears', () => {
    // An error explains the row; the same row without it paints a different sentence.
    expect(signature([queueRow({ prepareError: 'player_missing' })])).not.toBe(
      signature([queueRow({ prepareError: null })]),
    );
  });

  it('moves when the last error changes', () => {
    // The failure reason is on screen, so a new reason is news.
    expect(signature([queueRow({ lastError: 'torrent_missing' })])).not.toBe(
      signature([queueRow({ lastError: null })]),
    );
  });

  it('moves when the row is paused', () => {
    // A paused row draws a different badge; the timestamp is what says it is paused.
    expect(signature([queueRow({ pausedAt: '2026-11-04T12:00:00.000Z' })])).not.toBe(
      signature([queueRow({ pausedAt: null })]),
    );
  });

  it('ignores the order of the episode numbers', () => {
    // The set of episodes is what the row covers; the order it was written in is not.
    expect(signature([queueRow({ episodes: [3, 2] })])).toBe(
      signature([queueRow({ episodes: [2, 3] })]),
    );
  });

  it('ignores a frame that only re-stamps the row', () => {
    // The api touches these while it prepares and imports; each touch must not buy a read.
    const base = queueRow();
    expect(signature([queueRow({ ...base, updatedAt: '2026-11-05T09:00:00.000Z' })])).toBe(
      signature([base]),
    );
    expect(signature([queueRow({ ...base, createdAt: '2026-10-01T00:00:00.000Z' })])).toBe(
      signature([base]),
    );
    expect(signature([queueRow({ ...base, attempts: 9 })])).toBe(signature([base]));
  });

  it('leaves another series and another season out of the signature', () => {
    // Only this screen's rows are its season: a foreign row cannot make the page read.
    const mine = queueRow();
    const otherSeries = queueRow({
      id: 'other-series',
      seriesId: 8,
      series: { id: 8, title: 'Outra série' },
    });
    const otherSeason = queueRow({ id: 'other-season', season: 2 });
    expect(signature([mine, otherSeries, otherSeason])).toBe(signature([mine]));
    expect(signature([mine])).not.toBe('');
  });
});
