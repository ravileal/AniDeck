import { describe, expect, it } from 'vitest';
import type { QueueItemDTO, QueuePhase, QueueState, TorrentProgressDTO } from './types';
import { transferForEpisode } from './transferJoin';

/**
 * The join that decides which row owns an episode's verdict (spec 10, item 3).
 *
 * A season can have an old row still in flight next to the row that already imported the file. The
 * first covering row used to win, so the finished one's `settled` never reached the card and the old
 * torrent's percent kept the ring alive. The criteria are the ones `watchReadiness.ts` uses: a row
 * with the file first, then a row still in flight, and only then a terminal one.
 */

const PHASE_OF: Readonly<Record<QueueState, QueuePhase>> = {
  queued: 'queued',
  published: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
};

const row = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: 'old-row',
  seriesId: 2,
  releaseId: 41,
  season: 4,
  episodes: [1],
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: '2026-11-14T12:00:00.000Z',
  updatedAt: '2026-11-14T12:00:00.000Z',
  series: { id: 2, title: 'Tokyo Revengers' },
  source: null,
  timeline: [],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: 'old-row',
  swap: null,
  phase: PHASE_OF[overrides.state ?? 'downloading'],
  ...overrides,
});

const HASH = '0123456789abcdef0123456789abcdef01234567';

const sample = (): TorrentProgressDTO => ({
  infoHash: HASH.toLowerCase(),
  name: 'Tokyo Revengers S04E01',
  percent: 42.6,
  rateDownload: 2_000_000,
  rateUpload: 0,
  etaSeconds: 30,
  status: 4,
  leftBytes: 800,
  totalBytes: 1400,
  downloadedBytes: 600,
  downloadDir: '/downloads/anime',
  error: 0,
  errorString: '',
});

const target = { seriesId: 2, season: 4, number: 1 };

describe('transferForEpisode — which row owns the verdict', () => {
  it('prefers the imported row with the file over an older row still in flight', () => {
    const inFlight = row({
      source: { infoHash: HASH.toLowerCase() } as QueueItemDTO['source'],
    });
    const imported = row({
      id: 'new-row',
      state: 'imported',
      files: [
        {
          episode: 1,
          name: 'S04E01.mkv',
          size: 1400,
          path: '/animes/S04E01.mkv',
        },
      ],
    });

    // ANTES: the in-flight row alone really is moving — this is the ring the bug kept alive.
    expect(
      transferForEpisode([inFlight], new Map([[HASH.toLowerCase(), sample()]]), target, true),
    ).toEqual({
      kind: 'moving',
      percent: 43,
    });
    // DEPOIS: the file wins; no verdict that can paint a percent survives the join.
    expect(
      transferForEpisode(
        [inFlight, imported],
        new Map([[HASH.toLowerCase(), sample()]]),
        target,
        true,
      ),
    ).toEqual({ kind: 'settled', percent: null });
    // A positive plus a negative: no `moving`, no percent, whatever the old torrent still says.
    expect(
      transferForEpisode(
        [inFlight, imported],
        new Map([[HASH.toLowerCase(), sample()]]),
        target,
        true,
      ),
    ).not.toEqual({ kind: 'moving', percent: 43 });
  });

  it('prefers a row still in flight over a terminal row that has no file', () => {
    const failed = row({ id: 'failed-row', state: 'failed' });
    const inFlight = row({
      id: 'retry-row',
      source: { infoHash: HASH.toLowerCase() } as QueueItemDTO['source'],
    });
    // A terminal row with no file is not proof the retry stopped: the newest attempt owns the ring.
    expect(
      transferForEpisode(
        [failed, inFlight],
        new Map([[HASH.toLowerCase(), sample()]]),
        target,
        true,
      ),
    ).toEqual({ kind: 'moving', percent: 43 });
  });

  it('answers null when no row covers the series, the season or the episode', () => {
    const torrents = new Map([[HASH.toLowerCase(), sample()]]);
    // Positive: the matching row is read; a live client that does not hold the torrent says `absent`.
    expect(transferForEpisode([row()], torrents, target, true)).toEqual({
      kind: 'absent',
      percent: null,
    });
    // Negative: another series, another season and an episode outside the pack are not covered.
    expect(transferForEpisode([row()], torrents, { ...target, seriesId: 7 }, true)).toBeNull();
    expect(transferForEpisode([row()], torrents, { ...target, season: 1 }, true)).toBeNull();
    expect(
      transferForEpisode([row({ episodes: [2] })], torrents, { ...target, number: 9 }, true),
    ).toBeNull();
  });
});
