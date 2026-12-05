import { transferOf } from './transfer';
import type { TransferVerdict } from './transfer';
import type { QueuePhase, QueueState, TorrentProgressDTO } from './types';

/**
 * The join every screen uses: one episode, its covering queue row, and the client's live sample.
 *
 * Split from `transfer.ts` so the judgement (`transferOf`) and the lookup that feeds it can grow
 * apart; nothing here decides anything the judgement does not.
 */

/**
 * The verdict a screen paints for one queue row of one episode. The row is picked by
 * `(seriesId, season, episodes[])` — the same join the queue stream and the episode DTO use — so a
 * pack that covers nine episodes answers for all nine.
 *
 * Returns `null` when no row covers the episode: then nothing is in flight and the screen has
 * nothing to say about a transfer.
 */
export const transferForEpisode = (
  rows: readonly {
    series?: { id: number } | null;
    season: number;
    episodes: readonly number[];
    state: QueueState;
    phase?: QueuePhase | null;
    source?: { infoHash?: string | null } | null;
  }[],
  torrents: ReadonlyMap<string, TorrentProgressDTO>,
  target: { seriesId: number; season: number; number: number },
  clientKnown: boolean,
): TransferVerdict | null => {
  for (const row of rows) {
    if (row.series?.id !== target.seriesId) continue;
    if (row.season !== target.season) continue;
    if (!Array.isArray(row.episodes) || !row.episodes.includes(target.number)) continue;
    const hash = row.source?.infoHash?.toLowerCase() ?? '';
    return transferOf({
      state: row.state,
      phase: row.phase ?? null,
      sample: hash === '' ? null : (torrents.get(hash) ?? null),
      clientKnown,
    });
  }
  return null;
};
