import type { QueueItemDTO, TorrentProgressDTO } from '../types';

/**
 * `QueueState`s that are not a download any more: `importing` is already the copy into the library,
 * the others are settled. The ring is about bytes coming down, so none of them paints one.
 */
const SETTLED_QUEUE_STATES: ReadonlySet<string> = new Set([
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
]);

/**
 * The live download share of one episode, from the queue as the api pushes it (T64).
 *
 * Two facts that already exist on the screen are joined here, and nothing is polled: the `queue`
 * frame names the rows (and, through `source.infoHash`, the torrent each one is), the
 * `download.progress` sample carries Transmission's `percent`. A row that already settled is
 * skipped — its torrent may still be seeding at 100 % and that is not a download — so the only
 * number that can ever be painted is one of a download really in flight. `null` means "not known
 * yet", never "0 %".
 */
export const downloadPercentFor = (
  rows: readonly QueueItemDTO[],
  torrents: ReadonlyMap<string, TorrentProgressDTO>,
  target: { seriesId: number; season: number; number: number },
): number | null => {
  for (const row of rows) {
    if (row.series?.id !== target.seriesId) continue;
    if (row.season !== target.season) continue;
    if (!Array.isArray(row.episodes) || !row.episodes.includes(target.number)) continue;
    if (SETTLED_QUEUE_STATES.has(row.state)) continue;
    const hash = row.source?.infoHash?.toLowerCase() ?? '';
    if (hash === '') continue;
    const sample = torrents.get(hash);
    if (sample === undefined || !Number.isFinite(sample.percent)) continue;
    return Math.max(0, Math.min(100, Math.round(sample.percent)));
  }
  return null;
};
