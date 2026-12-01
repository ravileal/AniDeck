import {
  BadGatewayException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  describe as describeError,
  ensurePlayerEnabled,
  playerUnreachable,
  requireEpisodeId,
  requireQueueId,
} from './player.errors.js';

/** The contract's error surface: 404 for an id that cannot exist, 503 for a disabled feature, 502 for a dead player. */
describe('player errors — ids', () => {
  it('accepts a positive safe integer id and trims the text', () => {
    expect(requireEpisodeId('12')).toBe(12);
    expect(requireEpisodeId('  7 ')).toBe(7);
  });

  it('answers 404 not_found for anything that cannot be an episode id', () => {
    for (const raw of ['', ' ', 'x', '0', '-1', '1.5', '007x', '99999999999999999999999']) {
      const error = (() => {
        try {
          requireEpisodeId(raw);
        } catch (thrown) {
          return thrown;
        }
        return null;
      })();
      expect(error).toBeInstanceOf(NotFoundException);
      expect((error as NotFoundException).getResponse()).toEqual({ error: 'not_found' });
    }
  });

  it('treats a blank queue id as a row that does not exist', () => {
    expect(requireQueueId(' abc ')).toBe('abc');
    expect(() => requireQueueId('')).toThrow(NotFoundException);
  });
});

describe('player errors — feature and transport', () => {
  it('throws the 503 player_disabled only when the feature is off', () => {
    expect(() => ensurePlayerEnabled(true)).not.toThrow();
    const error = (() => {
      try {
        ensurePlayerEnabled(false);
      } catch (thrown) {
        return thrown;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      error: 'player_disabled',
    });
  });

  it('maps a player failure to 502 player_unreachable and names it for the log', () => {
    const logger = new Logger('test');
    const error = playerUnreachable(logger, 'listTorrents', new Error('connection refused'));
    expect(error).toBeInstanceOf(BadGatewayException);
    expect(error.getResponse()).toEqual({ error: 'player_unreachable' });
  });

  it('describes any thrown value for a log line', () => {
    expect(describeError(new Error('boom'))).toBe('boom');
    expect(describeError('plain')).toBe('plain');
  });
});
