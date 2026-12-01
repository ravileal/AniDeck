import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import { PlaybackAnswers } from './player.answers.js';
import { PlayerUrls } from './player.urls.js';

/**
 * The three DTO builders that do not touch the player: an unplayable answer is never `enabled`, its
 * reason survives, and the "awaiting data" answer is only enabled when the HLS URL can be built.
 */
const answers = (env: Record<string, string> = {}) => {
  const config = loadConfig({
    PLAYER_ENABLED: '1',
    PLAYER_URL: 'https://player.example',
    PLAYER_TOKEN: 'secret',
    ...env,
  });
  return new PlaybackAnswers(new PlayerUrls(config), config.playerToken);
};

describe('PlaybackAnswers', () => {
  it('builds a mode:none base that is never enabled and claims no subtitle', () => {
    const answer = answers().base('none', null, null, 'Title');
    expect(answer).toMatchObject({
      enabled: false,
      mode: 'none',
      hls_url: null,
      playerUrl: 'https://player.example?token=secret',
      playerBaseUrl: 'https://player.example',
      playerToken: 'secret',
      subtitle: { state: 'none' },
    });
  });

  it('carries the reason and the known hash of an unplayable answer', () => {
    const answer = answers().unplayable('file_missing', null, undefined, 'abc');
    expect(answer.reason).toBe('file_missing');
    expect(answer.hash).toBe('abc');
    expect(answer.title).toBe('');
  });

  it('enables the awaiting-data answer only when the HLS URL exists', () => {
    expect(answers().awaitingData('abc', 0, 'Title')).toMatchObject({
      enabled: true,
      mode: 'live',
      hls_url: 'https://player.example/hls/abc/0/master.m3u8?token=secret',
      reason: 'awaiting_data',
    });
    expect(answers({ PLAYER_URL: '' }).awaitingData('abc', 0, 'Title')).toMatchObject({
      enabled: false,
      hls_url: null,
    });
  });
});
