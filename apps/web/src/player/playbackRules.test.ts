import { describe, expect, it } from 'vitest';
import {
  isLiveDownloadState,
  isPlayableAnswer,
  isWatchableNow,
} from '../../../../packages/domain/src/playback-rules.js';
import type { PlaybackDTO, QueuePhase } from '../api/types';
import { hasLiveDownload } from '../tv/episodePlayback';
import { deriveEpisodeCardState } from '../tv/episode/state';
import type { EpisodeCardInput } from '../tv/episode/state';
import { isPlayablePlayback } from '../tv/focus/series/episode';
import { playbackTarget } from './playbackTarget';

/**
 * The front half of the consolidated rules. The old copies disagreed in three places: an uppercase
 * hash went to the player verbatim, `enabled`/`mode` were rechecked in every consumer, and
 * "a file answer means playable" outlived the deletion of the file.
 */

const NOW = Date.parse('2026-11-21T20:00:00.000Z');

const answer = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'live',
  hash: 'abcdef0123',
  file_index: 0,
  title: 'Show - 03',
  hls_url: 'http://player.test/hls/abcdef0123/0/master.m3u8',
  subtitle: { state: 'none', source: 'none', translated: false, track: null },
  playerUrl: 'http://player.test/?token=tok',
  playerBaseUrl: 'http://player.test',
  playerToken: 'tok',
  ...overrides,
});

const download = (state: 'importing' | 'imported', phase: QueuePhase) => ({
  queueItemId: 'q-1',
  state,
  infoHash: null,
  phase,
  prepareError: null,
  lastError: null,
  jumpedAt: null,
});

describe('one playable decision, shared by every consumer', () => {
  it('lowercases and trims the hash before it reaches the player', () => {
    const target = playbackTarget(answer({ hash: '  ABCDEF0123  ' }));
    expect(target).toEqual({ kind: 'torrent', hash: 'abcdef0123', index: 0 });
  });

  it('refuses an answer that is disabled or names nothing, in every consumer', () => {
    const disabled = answer({ enabled: false });
    expect(isPlayableAnswer(disabled)).toBe(false);
    expect(isPlayablePlayback(disabled)).toBe(false);
    expect(playbackTarget(disabled)).toBeNull();
    expect(isPlayableAnswer(answer({ mode: 'none', file_index: null }))).toBe(false);
  });

  it('keeps imported-without-a-file unplayable, with the file still playing', () => {
    const stale = answer({ mode: 'file' });
    expect(isWatchableNow(false, stale)).toBe(false);
    expect(isWatchableNow(true, stale)).toBe(true);
    const input = {
      episode: {
        id: 14,
        aired: true,
        airDate: '2026-10-02T16:53:00.000Z',
        monitored: false,
        hasFile: false,
        download: download('imported', 'imported'),
      },
      playback: { enabled: true, mode: 'file' },
      now: NOW,
    } as EpisodeCardInput;
    expect(deriveEpisodeCardState(input)).not.toMatchObject({ kind: 'downloaded' });
  });
});

describe('one live-download vocabulary on the front', () => {
  it('is live through importing and settled at imported', () => {
    expect(isLiveDownloadState('importing')).toBe(true);
    expect(isLiveDownloadState('imported')).toBe(false);
    expect(hasLiveDownload({ download: download('importing', 'importing') })).toBe(true);
    expect(hasLiveDownload({ download: download('imported', 'imported') })).toBe(false);
  });
});
