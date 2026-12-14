import { normaliseInfoHash } from '@ravileal/anideck-domain';
import { TERMINAL_QUEUE_STATES } from '../db/types.js';
import type { QueueItemWithContext } from '../db/types.js';
import type { RemovalDeps } from './series.removal.deps.js';

/** Settled history is purged; a live row whose torrent the delete removes is retired. */
const isSettled = (state: string): boolean =>
  (TERMINAL_QUEUE_STATES as readonly string[]).includes(state);

const covers = (item: QueueItemWithContext, season: number, number: number): boolean =>
  item.season === season && item.episodes.includes(number);

/** Everything the delete made grabbable again: the queue row's hash, else its release's. */
const hashesOf = (
  items: readonly QueueItemWithContext[],
  season: number,
  number: number,
): string[] =>
  items
    .filter((item) => covers(item, season, number))
    .flatMap((item) => {
      const hash = item.infoHash ?? item.release?.infoHash ?? null;
      return hash === null ? [] : [normaliseInfoHash(hash)];
    });

type RowOutcome = 'deleted' | 'trimmed' | 'retired' | 'kept';

/** Why a live row stops being a download when the delete takes its torrent away. */
const TORRENT_REMOVED = 'torrent_removed';

interface RowContext {
  readonly season: number;
  readonly number: number;
  readonly removeTorrent: boolean;
  readonly at: string;
}

/** Stamp the removed payload and end the row: the DTO keeps spelling an active state otherwise. */
const retireRow = async (
  deps: RemovalDeps,
  item: QueueItemWithContext,
  ctx: RowContext,
): Promise<RowOutcome> => {
  if (!ctx.removeTorrent) return 'kept';
  if ((await deps.queueRepo.markDownloadRemoved(item.id, ctx.at)) === null) return 'kept';
  const retired = await deps.queueRepo.transition(item.id, 'cancelled', {
    lastError: TORRENT_REMOVED,
  });
  return retired === null ? 'kept' : 'retired';
};

/**
 * A settled row goes or loses the episode; a live one loses it too (S71) and retires only
 * when its torrent is removed — the deleted number must not stay on a live roster, or a
 * later grab/cancel recomputes the wanted set from it and re-wants the deleted file.
 */
const settleRow = async (
  deps: RemovalDeps,
  item: QueueItemWithContext,
  ctx: RowContext,
): Promise<RowOutcome> => {
  if (!covers(item, ctx.season, ctx.number)) return 'kept';
  if (!isSettled(item.state)) {
    await deps.queueRepo.setEpisodes(
      item.id,
      item.episodes.filter((sibling) => sibling !== ctx.number),
    );
    if (!ctx.removeTorrent) return 'trimmed';
    const outcome = await retireRow(deps, item, ctx);
    return outcome === 'retired' ? 'retired' : 'trimmed';
  }
  if (item.episodes.length > 1) {
    await deps.queueRepo.setEpisodes(
      item.id,
      item.episodes.filter((sibling) => sibling !== ctx.number),
    );
    return 'trimmed';
  }
  return (await deps.queueRepo.deleteById(item.id)) ? 'deleted' : 'kept';
};

/** Blocklist writes come first: a rejection leaves the file, rows and event intact for a retry. */
export const purgeEpisodeDownloads = async (
  deps: RemovalDeps,
  seriesId: number,
  downloads: readonly QueueItemWithContext[],
  ctx: RowContext,
): Promise<void> => {
  const unblocked = await deps.queueRepo.unblockInfoHashes(
    hashesOf(downloads, ctx.season, ctx.number),
  );
  const targetExists = await deps.queueRepo.unblockSeries(seriesId, 'target_exists');

  const outcomes: RowOutcome[] = [];
  for (const item of downloads) outcomes.push(await settleRow(deps, item, ctx));
  const count = (outcome: RowOutcome): number =>
    outcomes.filter((entry) => entry === outcome).length;
  const deleted = count('deleted');
  const trimmed = count('trimmed');
  const retired = count('retired');

  if (deleted + trimmed + retired > 0) {
    await deps.queueRepo.clearEpisodeRemoved(seriesId, ctx.season, ctx.number);
  }
  deps.logger.log(
    `episode file removed: series ${seriesId} S${ctx.season}E${ctx.number} — ${deleted} queue row(s) deleted, ${trimmed} trimmed, ${retired} retired, ${unblocked} hash(es) and ${targetExists} target_exists refusal(s) unblocked`,
  );
};
