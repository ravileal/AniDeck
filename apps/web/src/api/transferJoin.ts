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
    /** The importer's placed files; one of them for this episode proves the row finished. */
    files?: readonly { episode: number }[] | null;
  }[],
  torrents: ReadonlyMap<string, TorrentProgressDTO>,
  target: { seriesId: number; season: number; number: number },
  clientKnown: boolean,
): TransferVerdict | null => {
  const covers = (row: (typeof rows)[number]): boolean =>
    row.series?.id === target.seriesId &&
    row.season === target.season &&
    Array.isArray(row.episodes) &&
    row.episodes.includes(target.number);
  /**
   * The order `watchReadiness.ts` uses: a row that already placed the file, then a row still in
   * flight (a retry next to a failed attempt), only then a terminal row. Picking the first covering
   * row let a stale torrent keep the percent ring alive over an imported episode (spec 10, item 3).
   */
  const terminal: ReadonlySet<QueueState> = new Set(['imported', 'failed', 'cancelled', 'swapped']);
  const chosen =
    rows.find((row) => covers(row) && row.files?.some((file) => file.episode === target.number)) ??
    rows.find((row) => covers(row) && !terminal.has(row.state)) ??
    rows.find(covers);
  if (chosen === undefined) return null;

  const hash = chosen.source?.infoHash?.toLowerCase() ?? '';
  return transferOf({
    state: chosen.state,
    phase: chosen.phase ?? null,
    sample: hash === '' ? null : (torrents.get(hash) ?? null),
    clientKnown,
  });
};
