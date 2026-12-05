import { describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { deriveEpisodeActionsState } from './episodeActions';
import { failureRetry } from './failureRetry';

/**
 * The modal's verb is the row's own (T85): a failed download retries the download, a preparation
 * the player refused retries the preparation, and any other kind gets no action at all — the dialog
 * must never promise a request the row would not send.
 */

const handlers = {
  onRetry: vi.fn(),
  onRetryPrepare: vi.fn(),
};

const stateOf = (episode: EpisodeDTO) =>
  deriveEpisodeActionsState({
    episode,
    code: 'S01E04',
    seriesTitle: 'Yagate Kimi ni Naru',
    finished: false,
    disabled: false,
    busy: false,
    removing: false,
    removed: false,
    armed: false,
    transfer: null,
  });

const episode = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 21,
  seriesId: 3,
  season: 1,
  number: 4,
  title: null,
  airDate: '2026-06-03T00:00:00.000Z',
  monitored: true,
  hasFile: false,
  watched: false,
  file: null,
  status: 'failed',
  aired: true,
  download: {
    queueItemId: 'queue-1',
    state: 'failed',
    infoHash: null,
    phase: 'failed',
    prepareError: null,
    lastError: 'no_healthy_peers',
    jumpedAt: null,
  },
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  playback: { state: 'no_file', reason: null },
  ...overrides,
});

describe('failureRetry', () => {
  it('hands a failed download the row retry', () => {
    expect(failureRetry(stateOf(episode()), handlers)).toBe(handlers.onRetry);
  });

  it('hands a preparation failure the player retry, not a second download', () => {
    const state = stateOf(
      episode({
        playback: { state: 'player_unavailable', reason: 'player_refused' },
      }),
    );
    expect(failureRetry(state, handlers)).toBe(handlers.onRetryPrepare);
  });

  it('offers nothing for a row whose failure has no retry verb', () => {
    const state = stateOf(
      episode({
        status: 'downloading',
        download: {
          queueItemId: 'queue-1',
          state: 'downloading',
          infoHash: 'abc',
          phase: 'failed',
          prepareError: null,
          lastError: 'no_healthy_peers',
          jumpedAt: null,
        },
      }),
    );
    expect(state.failure).not.toBeNull();
    expect(failureRetry(state, handlers)).toBeUndefined();
  });
});
