import { describe, expect, it } from 'vitest';
import {
  episodeFixture as episode,
  queueRowFixture as queueRow,
  seriesFixture as series,
  torrentSampleFixture as sample,
} from '../../../test/seriesFixtures';
import {
  buildProgressFor,
  buildTransferFor,
  episodeCode,
  modalLabel,
  movieRow,
  optionsLabel,
  rowKey,
  selectSeasonEpisodes,
  tableRowKey,
} from './rows';

/**
 * The rows of one season: which ones exist, in what order, and what identifies each of them.
 *
 * A tracked item is one season, and a film is one row — the two rules the page used to apply inline
 * on every render. They are asserted here without a screen, together with the download share the
 * play border reads from the queue stream (T64).
 */

describe('episode codes and keys', () => {
  it('prints the number padded, or Filme for a movie', () => {
    expect(episodeCode(episode({ number: 3 }), false)).toBe('E03');
    expect(episodeCode(episode({ number: 12 }), false)).toBe('E12');
    expect(episodeCode(episode({ number: 1 }), true)).toBe('Filme');
  });

  it('keys a row by season and number, and a table row by id when it has one', () => {
    expect(rowKey(episode({ season: 2, number: 9 }))).toBe('2:9');
    expect(tableRowKey(episode({ id: 55 }))).toBe('55');
    expect(tableRowKey(episode({ id: null, season: 1, number: 4 }))).toBe('synthetic:1:4');
  });

  it('reads the modals labels from the film flag, not from the episode', () => {
    expect(modalLabel(true)).toBe('Filme');
    expect(modalLabel(false)).toBeUndefined();
    expect(optionsLabel(episode({ number: 3 }), true)).toBe('Filme');
    expect(optionsLabel(episode({ number: 3 }), false)).toBe('E03');
    expect(optionsLabel(null, false)).toBe('');
  });
});

describe('the season on screen', () => {
  it('keeps the season, orders by number and drops another cour', () => {
    const rows = selectSeasonEpisodes(
      series({
        season: 2,
        episodes: [
          episode({ number: 3, season: 2 }),
          episode({ number: 1, season: 1 }),
          episode({ number: 1, season: 2 }),
        ],
      }),
    );
    expect(rows.map((row) => row.number)).toEqual([1, 3]);
  });

  it('is empty with no series at all', () => {
    expect(selectSeasonEpisodes(null)).toEqual([]);
  });

  it('narrows a film to exactly one row', () => {
    const rows = selectSeasonEpisodes(
      series({ format: 'MOVIE', episodes: [episode({ number: 1 }), episode({ number: 2 })] }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.number).toBe(1);
  });

  it('invents the single film row when AniList reported no episodes', () => {
    const rows = selectSeasonEpisodes(series({ format: 'MOVIE', season: 3, episodes: [] }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ season: 3, number: 1, synthetic: true, aired: true });
  });

  it('gives the invented row the series flag as its status', () => {
    const tracked = movieRow(series({ monitored: true }));
    const untracked = movieRow(series({ monitored: false }));
    expect(tracked.status).toBe('ready');
    expect(untracked.status).toBe('untracked');
  });
});

describe('download share per row', () => {
  const downloading = episode({ number: 2, status: 'downloading' });

  it('reads the moving share of the row the client is fetching', () => {
    const progress = buildProgressFor(
      series(),
      [downloading],
      [queueRow({ state: 'published', phase: 'downloading' })],
      new Map([['abcdef0123456789', sample({ percent: 42.4 })]]),
    );
    expect(progress.get('1:2')).toBe(42);
  });

  it('paints nothing for a row the api does not call downloading', () => {
    expect(
      buildProgressFor(
        series(),
        [episode({ number: 2, status: 'ready' })],
        [queueRow()],
        new Map([['abcdef0123456789', sample()]]),
      ).size,
    ).toBe(0);
  });

  it('paints nothing while the client holds the torrent in its queue', () => {
    // The tag says the wait; the arc would claim a progress the torrent does not have.
    const progress = buildProgressFor(
      series(),
      [downloading],
      [queueRow({ state: 'published', phase: 'queued' })],
      new Map(),
    );
    expect(progress.size).toBe(0);
  });

  it('paints nothing once every byte arrived', () => {
    // A finished torrent is not a running download: the ring must not survive the arrival.
    expect(
      buildProgressFor(
        series(),
        [downloading],
        [queueRow({ state: 'published', phase: 'downloading' })],
        new Map([['abcdef0123456789', sample({ percent: 100, leftBytes: 0 })]]),
      ).size,
    ).toBe(0);
  });
});

describe('the client verdict per row', () => {
  const downloading = episode({ number: 2, status: 'downloading' });

  it('joins the sample of the torrent the covering row added', () => {
    const verdicts = buildTransferFor(
      series(),
      [downloading],
      [queueRow({ state: 'published', phase: 'downloading' })],
      new Map([['abcdef0123456789', sample()]]),
      true,
    );
    expect(verdicts.get('1:2')).toEqual({ kind: 'moving', percent: 42 });
  });

  it('says the torrent is absent only when the upstream is trusted', () => {
    const rows = [queueRow({ state: 'published', phase: 'downloading' })];
    expect(buildTransferFor(series(), [downloading], rows, new Map(), true).get('1:2')).toEqual({
      kind: 'absent',
      percent: null,
    });
    // A dead hub proves nothing: the row waits for an answer instead of claiming an absence.
    expect(buildTransferFor(series(), [downloading], rows, new Map(), false).get('1:2')).toEqual({
      kind: 'undetermined',
      percent: null,
    });
  });

  it('has nothing to say about a row the api does not call downloading', () => {
    expect(
      buildTransferFor(
        series(),
        [episode({ number: 2, status: 'ready' })],
        [queueRow()],
        new Map(),
        true,
      ).size,
    ).toBe(0);
  });
});
