import { describe, expect, it } from 'vitest';
import type { PlaybackDTO } from '../api/types';
import type { TvEpisode } from './tvSeriesApi';
import {
  episodePlaybackKey,
  hasLiveDownload,
  mergePlaybackAnswers,
  playbackFor,
  playbackForId,
  playbackIdentities,
} from './episodePlayback';
import type { PlaybackEntry } from './episodePlayback';

/**
 * The cache's contract (Onda 0 of the episode card plan).
 *
 * The bug it exists for was measured on the live TV: the screen kept every answer it had ever read,
 * so an episode whose file was deleted hours earlier still answered `playable` and its card offered
 * no `Baixar`, no `Excluir` and no reason. The rule is that an answer belongs to the *identity* it
 * was read for — id, `hasFile` and the queue row — so a mutation invalidates it on the next read.
 */

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => {
  const hasFile = overrides.hasFile ?? true;
  return {
    id: 14,
    seriesId: 2,
    season: 4,
    number: 1,
    title: null,
    airDate: '2026-10-02T16:53:00.000Z',
    monitored: true,
    hasFile,
    watched: false,
    aired: true,
    file: null,
    status: 'imported',
    download: null,
    pack: null,
    synthetic: false,
    progress: null,
    thumbUrl: null,
    playback: hasFile ? { state: 'ready', reason: null } : { state: 'no_file', reason: null },
    ...overrides,
  };
};

const answer = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: 'a'.repeat(40),
  file_index: 0,
  title: 'Tokyo Revengers · E01',
  hls_url: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'http://player.local:8482/watch',
  ...overrides,
});

describe('episodePlaybackKey — what a playback answer belongs to', () => {
  it('is null when the question is not worth asking', () => {
    // No persisted row (derived from releases, read-only).
    expect(episodePlaybackKey(episode({ id: null }))).toBeNull();
    // Neither a file nor a queue row behind it.
    expect(episodePlaybackKey(episode({ hasFile: false }))).toBeNull();
  });

  it('names the id, the file and the queue row the answer is built from', () => {
    expect(episodePlaybackKey(episode())).toBe('14:file:none:ready');
    expect(
      episodePlaybackKey(
        episode({
          hasFile: false,
          download: {
            queueItemId: 'q1',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ),
    ).toBe('14:live:downloading|downloading:no_file');
    // The phase is part of the queue state: `published` while preparing and while downloading are
    // two different answers.
    expect(
      episodePlaybackKey(
        episode({
          hasFile: false,
          download: {
            queueItemId: 'q1',
            state: 'published',
            phase: 'preparing',
            infoHash: null,
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ),
    ).toBe('14:live:published|preparing:no_file');
  });

  it('spec 58: changes when the persisted playback verdict changes (state or reason)', () => {
    const unverified = episode({ playback: { state: 'unverified', reason: null } });
    const ready = episode({ playback: { state: 'ready', reason: null } });
    const unavailable = episode({
      playback: { state: 'player_unavailable', reason: 'player_unreachable' },
    });
    const refused = episode({
      playback: { state: 'player_unavailable', reason: 'player_refused' },
    });
    expect(episodePlaybackKey(unverified)).not.toBe(episodePlaybackKey(ready));
    expect(episodePlaybackKey(unavailable)).not.toBe(episodePlaybackKey(ready));
    expect(episodePlaybackKey(unavailable)).not.toBe(episodePlaybackKey(refused));
    // A cached answer read for the old verdict is refused after the verdict changes.
    const entries = {
      14: { key: episodePlaybackKey(unverified) as string, playback: answer() },
    };
    expect(playbackFor(entries, ready)).toBeNull();
  });

  it('changes when the file changes, and when the queue row moves', () => {
    const withFile = episodePlaybackKey(episode());
    const withoutFile = episodePlaybackKey(episode({ hasFile: false, status: 'ready' }));
    expect(withFile).not.toBe(withoutFile);

    const queued = episodePlaybackKey(
      episode({
        hasFile: false,
        download: {
          queueItemId: 'q1',
          state: 'queued',
          infoHash: null,
          phase: 'queued',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    );
    const downloading = episodePlaybackKey(
      episode({
        hasFile: false,
        download: {
          queueItemId: 'q1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    );
    expect(queued).not.toBe(downloading);
  });
});

describe('playbackIdentities — the season as the cache sees it', () => {
  it('lists only the episodes with something behind them, in list order', () => {
    const identities = playbackIdentities([
      episode({ id: 14, number: 1 }),
      episode({ id: 15, number: 2, hasFile: false }),
      episode({
        id: 16,
        number: 3,
        hasFile: false,
        download: {
          queueItemId: 'q',
          state: 'queued',
          infoHash: null,
          phase: 'queued',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ]);
    expect([...identities.entries()]).toEqual([
      [14, '14:file:none:ready'],
      [16, '16:live:queued|queued:no_file'],
    ]);
  });
});

describe('mergePlaybackAnswers — invalidation by identity, keeping the rest (T74)', () => {
  const entry = (key: string, playback: PlaybackDTO = answer()): PlaybackEntry => ({
    key,
    playback,
  });

  it('drops the answer of an episode that lost its file, and keeps the others', () => {
    // Before the delete: three episodes with a file, all answered.
    const before: Record<number, PlaybackEntry> = {
      14: entry('14:file:none:ready'),
      15: entry('15:file:none:ready'),
      16: entry('16:file:none:ready'),
    };
    // After the read: 14 lost its file, nothing queued for it; the other two are untouched.
    const after = playbackIdentities([
      episode({ id: 14, hasFile: false, status: 'ready' }),
      episode({ id: 15, number: 2 }),
      episode({ id: 16, number: 3 }),
    ]);

    const merged = mergePlaybackAnswers(before, [], after);
    expect(Object.keys(merged)).toEqual(['15', '16']);
    expect(playbackFor(merged, episode({ id: 14, hasFile: false, status: 'ready' }))).toBeNull();
    expect(playbackFor(merged, episode({ id: 15, number: 2 }))).not.toBeNull();
  });

  it('keeps the last known answer when a read fails (T74)', () => {
    const before: Record<number, PlaybackEntry> = {
      14: entry('14:file:none:ready'),
      15: entry('15:file:none:ready'),
    };
    const identities = playbackIdentities([episode({ id: 14 }), episode({ id: 15, number: 2 })]);
    // Every read of this round failed: `null` is "no answer", never "the answer is no".
    const merged = mergePlaybackAnswers(
      before,
      [
        { episodeId: 14, key: '14:file:none:ready', playback: null },
        { episodeId: 15, key: '15:file:none:ready', playback: null },
      ],
      identities,
    );
    expect(Object.keys(merged)).toEqual(['14', '15']);
  });

  it('stores a fresh answer for the identity it was read for', () => {
    const identities = playbackIdentities([episode({ id: 14 })]);
    const merged = mergePlaybackAnswers(
      {},
      [{ episodeId: 14, key: '14:file:none:ready', playback: answer({ file_index: 3 }) }],
      identities,
    );
    expect(merged[14]?.playback.file_index).toBe(3);
  });

  it('drops an answer that arrives for an identity the season already left', () => {
    // The read was sent while the file was there; by the time it lands, it is gone.
    const identities = playbackIdentities([episode({ id: 14, hasFile: false, status: 'ready' })]);
    const merged = mergePlaybackAnswers(
      {},
      [{ episodeId: 14, key: '14:file:none:ready', playback: answer() }],
      identities,
    );
    expect(merged).toEqual({});
  });

  it('never answers for an episode the season no longer has', () => {
    const before: Record<number, PlaybackEntry> = { 99: entry('99:file:none:ready') };
    expect(mergePlaybackAnswers(before, [], playbackIdentities([episode()]))).toEqual({});
  });
});

describe('playbackFor — the answer that still describes the episode', () => {
  it('refuses an entry read for another identity', () => {
    const entries = { 14: { key: '14:file:none:ready', playback: answer() } };
    expect(playbackFor(entries, episode({ hasFile: false, status: 'ready' }))).toBeNull();
    expect(playbackForId(entries, new Map([[14, '14:live:none:no_file']]), 14)).toBeNull();
  });

  it('answers for the same identity, and only for a known id', () => {
    const entries = { 14: { key: '14:file:none:ready', playback: answer() } };
    expect(playbackFor(entries, episode())).not.toBeNull();
    expect(playbackForId(entries, new Map([[14, '14:file:none:ready']]), 14)).not.toBeNull();
    expect(playbackForId(entries, new Map([[14, '14:file:none:ready']]), null)).toBeNull();
    expect(playbackFor(entries, episode({ id: null }))).toBeNull();
  });
});

describe('hasLiveDownload — the only queue states that keep a fileless episode playable', () => {
  it('is true for the pipeline states, false for the settled ones', () => {
    for (const state of ['queued', 'published', 'downloading', 'importing'] as const) {
      expect(
        hasLiveDownload(
          episode({
            download: {
              queueItemId: 'q',
              state,
              infoHash: null,
              phase: 'downloading',
              prepareError: null,
              lastError: null,
              jumpedAt: null,
            },
          }),
        ),
      ).toBe(true);
    }
    for (const state of ['imported', 'failed', 'cancelled', 'swapped'] as const) {
      expect(
        hasLiveDownload(
          episode({
            download: {
              queueItemId: 'q',
              state,
              infoHash: null,
              phase: 'downloading',
              prepareError: null,
              lastError: null,
              jumpedAt: null,
            },
          }),
        ),
      ).toBe(false);
    }
    expect(hasLiveDownload(episode({ download: null }))).toBe(false);
  });
});
