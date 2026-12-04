import type { SeriesDeps } from './series.deps.js';

/**
 * What a delete reads: the series remove shares these with the episode delete and the queue
 * cancel (T25.1, T49, T52, T96).
 *
 * `transmission` is here rather than in a second type because the series delete drops the torrent
 * it just orphaned; a caller without a client (the queue cancel) passes `null`, which the removal
 * reports as `transmission_not_configured` instead of inventing a success.
 */
export type RemovalDeps = Pick<
  SeriesDeps,
  | 'seriesRepo'
  | 'episodeRepo'
  | 'queueRepo'
  | 'publisher'
  | 'config'
  | 'logger'
  | 'playerVerdicts'
  | 'playerSessions'
  | 'transmission'
>;
