import { describe, expect, it } from 'vitest';
import type { Episode, ParsedReleaseData, QueueItemWithContext, Release } from '../db/types.js';
import {
  packTorrentAction,
  seriesRemovalActions,
  stillHasFile,
  torrentForEpisode,
} from './series.torrent.js';

/**
 * T25.3 + T49 — the torrent bookkeeping of a removal, unit tested on its own.
 *
 * These helpers were extracted out of `SeriesService` verbatim; the tests pin the two facts the
 * executor depends on: which torrent a file belonged to (queue row hash first, release hash as the
 * fallback) and whether dropping the file may drop the torrent (a pack keeps it while a sibling
 * still has a file; a batch of events of one hash only removes it on the last).
 */

const release = (overrides: Partial<Release> = {}): Release => ({
  id: 1,
  seriesId: 1,
  indexer: 'nyaa',
  title: 'release',
  guid: 'guid:1',
  infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
  size: 1_000_000_000,
  seeders: 5,
  category: null,
  parsed: {} as ParsedReleaseData,
  score: 50,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const queueItem = (overrides: Partial<QueueItemWithContext> = {}): QueueItemWithContext => ({
  id: 'queue-1',
  seriesId: 1,
  releaseId: 1,
  season: 1,
  episodes: [1],
  magnet: null,
  torrentUrl: null,
  infoHash: null,
  state: 'imported',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:10:00.000Z',
  seriesTitle: 'Airing Now',
  release: release(),
  ...overrides,
});

const episodeRow = (overrides: Partial<Episode> = {}): Episode => ({
  id: 100,
  seriesId: 1,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  watched: false,
  file: null,
  ...overrides,
});

const fileRow = (id: number, path: string) => ({
  id,
  episodeId: id,
  path,
  size: 1,
  quality: null,
  releaseGroup: null,
  importedAt: '2026-10-30T03:00:00.000Z',
  sourcePath: null,
});

describe('torrentForEpisode', () => {
  it('answers a null torrent when no queue row covers the episode', () => {
    expect(torrentForEpisode([], 1, 1)).toEqual({
      infoHash: null,
      downloadId: null,
      episodes: [],
    });
  });

  it("prefers the queue row's own hash and normalises it to lower case", () => {
    const item = queueItem({ infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333' });

    expect(torrentForEpisode([item], 1, 1)).toEqual({
      infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
      downloadId: 'queue-1',
      episodes: [1],
      roster: [{ season: 1, episode: 1, active: false }],
    });
  });

  it('K3: unions every row sharing the hash, whatever created it, and marks active rows', () => {
    const covering = queueItem({
      id: 'queue-1',
      episodes: [1],
      infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
      state: 'imported',
    });
    const sibling = queueItem({
      id: 'queue-9',
      episodes: [9],
      infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
      state: 'downloading',
    });
    const otherSeason = queueItem({
      id: 'queue-s2',
      season: 2,
      episodes: [3],
      infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
      state: 'queued',
    });
    const unrelated = queueItem({
      id: 'queue-other',
      episodes: [5],
      infoHash: '1111111111111111111111111111111111111111',
      state: 'downloading',
    });

    const torrent = torrentForEpisode([covering, sibling, otherSeason, unrelated], 1, 1);

    expect(torrent.downloadId).toBe('queue-1');
    expect(torrent.episodes).toEqual([1, 9]);
    expect(torrent.roster).toEqual([
      { season: 1, episode: 1, active: false },
      { season: 1, episode: 9, active: true },
      { season: 2, episode: 3, active: true },
    ]);
  });

  it("falls back to the release's hash when the row has none", () => {
    const item = queueItem({ infoHash: null });

    expect(torrentForEpisode([item], 1, 1).infoHash).toBe(
      'abcdef0123456789abcdef0123456789abcdef01',
    );
  });

  it('ignores a row of another season, even when it names the same number', () => {
    const item = queueItem({ season: 2, infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333' });

    expect(torrentForEpisode([item], 1, 1).downloadId).toBeNull();
  });
});

describe('stillHasFile', () => {
  it('is true only for a row of that season and number that still has a file', () => {
    const rows = [episodeRow({ number: 1, file: fileRow(11, '/library/E01.mkv') })];

    expect(stillHasFile(rows, 1, 1)).toBe(true);
    expect(stillHasFile(rows, 1, 2)).toBe(false);
    expect(stillHasFile(rows, 2, 1)).toBe(false);
    expect(stillHasFile([episodeRow({ number: 1, file: null })], 1, 1)).toBe(false);
  });
});

describe('packTorrentAction', () => {
  const torrent = { infoHash: 'abc', downloadId: 'queue-1', episodes: [1, 2] };

  it('keeps the torrent while a sibling of the same pack still has a file', () => {
    const rows = [episodeRow({ number: 2, file: fileRow(12, '/library/E02.mkv') })];

    expect(packTorrentAction(rows, torrent, 1, 1)).toBe('keep');
  });

  it('removes the torrent once no sibling has a file left', () => {
    const rows = [episodeRow({ number: 1, file: null }), episodeRow({ number: 2, file: null })];

    expect(packTorrentAction(rows, torrent, 1, 1)).toBe('remove');
  });

  it('removes a single-episode torrent', () => {
    const single = { ...torrent, episodes: [1] };
    const rows = [episodeRow({ number: 1, file: null })];

    expect(packTorrentAction(rows, single, 1, 1)).toBe('remove');
  });

  it('does not let an episode grabbed in a separate torrent keep the pack alive', () => {
    const single = { ...torrent, episodes: [1] };
    const rows = [episodeRow({ number: 2, file: fileRow(12, '/library/E02.mkv') })];

    expect(packTorrentAction(rows, single, 1, 1)).toBe('remove');
  });

  it('answers remove when no queue row covers the file at all', () => {
    const uncovered = { infoHash: null, downloadId: null, episodes: [] };

    expect(packTorrentAction([], uncovered, 1, 1)).toBe('remove');
  });

  it('K3: keeps the torrent when a sibling in another row of the same hash still has a file', () => {
    const covering = queueItem({
      id: 'queue-1',
      episodes: [1],
      infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
      state: 'imported',
    });
    const sibling = queueItem({
      id: 'queue-9',
      episodes: [9],
      infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
      state: 'imported',
    });
    const crossRow = torrentForEpisode([covering, sibling], 1, 1);
    const rows = [episodeRow({ number: 9, file: fileRow(19, '/library/E09.mkv') })];

    expect(packTorrentAction(rows, crossRow, 1, 1)).toBe('keep');
  });

  it('K3: keeps the torrent when an active row of the same hash names a sibling, even with no file yet', () => {
    const covering = queueItem({
      id: 'queue-1',
      episodes: [1],
      infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
      state: 'imported',
    });
    const sibling = queueItem({
      id: 'queue-9',
      episodes: [9],
      infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
      state: 'downloading',
    });
    const crossRow = torrentForEpisode([covering, sibling], 1, 1);
    const rows = [episodeRow({ number: 9, file: null })];

    expect(packTorrentAction(rows, crossRow, 1, 1)).toBe('keep');
  });

  it('K3: a paused active sibling still keeps the torrent (the marker never changes the state)', () => {
    const covering = queueItem({
      id: 'queue-1',
      episodes: [1],
      infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
      state: 'imported',
    });
    const sibling = queueItem({
      id: 'queue-9',
      episodes: [9],
      infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
      state: 'downloading',
      pausedAt: '2026-10-30T03:00:00.000Z',
    });
    const crossRow = torrentForEpisode([covering, sibling], 1, 1);

    expect(packTorrentAction([], crossRow, 1, 1)).toBe('keep');
  });

  it('K3 negative: an inactive same-hash sibling with no file does not keep the torrent', () => {
    const covering = queueItem({
      id: 'queue-1',
      episodes: [1],
      infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
      state: 'imported',
    });
    const sibling = queueItem({
      id: 'queue-9',
      episodes: [9],
      infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
      state: 'failed',
    });
    const crossRow = torrentForEpisode([covering, sibling], 1, 1);
    const rows = [episodeRow({ number: 9, file: null })];

    expect(packTorrentAction(rows, crossRow, 1, 1)).toBe('remove');
  });

  it('K3: an active row of another season on the same hash keeps the torrent', () => {
    const covering = queueItem({
      id: 'queue-1',
      episodes: [1],
      infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
      state: 'imported',
    });
    const sibling = queueItem({
      id: 'queue-s2',
      season: 2,
      episodes: [3],
      infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
      state: 'queued',
    });
    const crossRow = torrentForEpisode([covering, sibling], 1, 1);

    expect(packTorrentAction([], crossRow, 1, 1)).toBe('keep');
  });
});

describe('seriesRemovalActions', () => {
  it('keeps every event of a hash but the last one', () => {
    const actions = seriesRemovalActions([
      { info_hash: 'abc' },
      { info_hash: 'abc' },
      { info_hash: 'abc' },
    ]);

    expect(actions).toEqual(['keep', 'keep', 'remove']);
  });

  it('removes each file of a distinct hash on its own event', () => {
    const actions = seriesRemovalActions([{ info_hash: 'abc' }, { info_hash: 'def' }]);

    expect(actions).toEqual(['remove', 'remove']);
  });

  it('always removes a null hash, and does not let it consume a real one', () => {
    const actions = seriesRemovalActions([{ info_hash: null }, { info_hash: 'abc' }]);

    expect(actions).toEqual(['remove', 'remove']);
  });
});
