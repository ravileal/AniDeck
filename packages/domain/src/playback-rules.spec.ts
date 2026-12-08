import { describe, expect, it } from 'vitest';
import { normaliseInfoHashOrNull } from './hash.js';
import {
  GRAB_ACTIVE_STATES,
  LIVE_DOWNLOAD_STATES,
  isGrabActiveState,
  isLiveDownloadState,
  isPlayableAnswer,
  isWatchableNow,
} from './playback-rules.js';

/**
 * The two meanings the old copies blurred into one list:
 *
 * - "the download is still on its way" (playback may start) includes `importing`;
 * - "the release still occupies a queue row" (grab idempotency) does not.
 *
 * The lifecycle is measured in three points: downloading (ANTES), importing (DURANTE) and imported
 * with no file (DEPOIS), with both the present and the absent assertion at each point.
 */
describe('the one vocabulary of a download that is still on its way', () => {
  it('names the two lists by what they do, not by what they look like', () => {
    expect(LIVE_DOWNLOAD_STATES).toEqual(['queued', 'published', 'downloading', 'importing']);
    expect(GRAB_ACTIVE_STATES).toEqual(['queued', 'published', 'downloading']);
    expect(isLiveDownloadState('importing')).toBe(true);
    expect(isGrabActiveState('importing')).toBe(false);
    expect(isLiveDownloadState('imported')).toBe(false);
    expect(isGrabActiveState('downloading')).toBe(true);
  });

  it('measures ANTES, DURANTE and DEPOIS of a download whose file never arrives', () => {
    // ANTES — bytes are moving: a live answer is watchable, a stale file answer is not.
    expect(isLiveDownloadState('downloading')).toBe(true);
    expect(isWatchableNow(false, { enabled: true, mode: 'live' })).toBe(true);
    expect(isWatchableNow(false, { enabled: true, mode: 'file' })).toBe(false);

    // DURANTE — importing is still live for playback, still not grab-active.
    expect(isLiveDownloadState('importing')).toBe(true);
    expect(isGrabActiveState('importing')).toBe(false);
    expect(isWatchableNow(false, { enabled: true, mode: 'live' })).toBe(true);

    // DEPOIS — imported with no file: nothing live, a stale file answer stays refused.
    expect(isLiveDownloadState('imported')).toBe(false);
    expect(isWatchableNow(false, { enabled: true, mode: 'file' })).toBe(false);
    expect(isWatchableNow(true, { enabled: true, mode: 'file' })).toBe(true);
    expect(isPlayableAnswer({ enabled: false, mode: 'file' })).toBe(false);
    expect(isPlayableAnswer(null)).toBe(false);
  });
});

describe('normaliseInfoHashOrNull', () => {
  it('collapses uppercase and surrounding space, and is null for an empty hash', () => {
    expect(normaliseInfoHashOrNull('  ABCDEF0123  ')).toBe('abcdef0123');
    expect(normaliseInfoHashOrNull('   ')).toBeNull();
    expect(normaliseInfoHashOrNull(null)).toBeNull();
    expect(normaliseInfoHashOrNull(undefined)).toBeNull();
  });
});
