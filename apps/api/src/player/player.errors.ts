import {
  BadGatewayException,
  type Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

/**
 * The playback contract's error surface, in one place.
 *
 * Every route answers one of three errors and nothing else: `503 player_disabled` (feature off,
 * checked before any read), `404 not_found` (the episode or queue row does not exist) and
 * `502 player_unreachable` (the player did not answer). A raw 500 is never a documented outcome,
 * so the mapping lives here instead of being repeated by each service that throws it.
 *
 * The episode-id rule is shared with the progress route and is re-exported from where it already
 * lives, so the api has one `/^\d+$/` parser instead of two that can drift.
 */
export { requireEpisodeId } from '../progress/episode-progress.service.js';

/** A queue id is opaque, so only the empty string is malformed: that row does not exist either. */
export const requireQueueId = (rawId: string): string => {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (id === '') throw new NotFoundException({ error: 'not_found' });
  return id;
};

/** The 503 the whole feature answers when `PLAYER_ENABLED` is off (checked before any read). */
export const ensurePlayerEnabled = (playerEnabled: boolean): void => {
  if (!playerEnabled) throw new ServiceUnavailableException({ error: 'player_disabled' });
};

/** Message of an unknown thrown value, for the log lines of the watch and probe paths. */
export const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** One log line naming what failed, then the contract's `502 player_unreachable`. */
export const playerUnreachable = (
  logger: Logger,
  what: string,
  error: unknown,
): BadGatewayException => {
  logger.warn(`player ${what} failed: ${describe(error)}`);
  return new BadGatewayException({ error: 'player_unreachable' });
};
