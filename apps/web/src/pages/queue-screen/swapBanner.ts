import { dominantSwapReason, newestSwap, queueSwapReasonLabel } from '../../api/queueSwap';
import type { QueueItemDTO, QueueSwapFeedEntryDTO, QueueSwapFeedDTO } from '../../api/types';
import type { TorrentHistoryTarget } from '../components/TorrentHistoryModal';

/**
 * The swap banner's one line (T28.4), derived without React.
 *
 * `count` is the api's total for the window and the dominant reason comes from the swaps it listed;
 * zero swaps means nothing is rendered at all — no "0 swaps" placeholder — and a report whose list
 * is empty cannot open a chain either.
 */

export interface SwapBannerFacts {
  /** The sentence the banner prints, reason included when the api named a dominant one. */
  text: string;
  /** The newest swap of the window; its chain is what the banner's button opens. */
  newest: QueueSwapFeedEntryDTO;
}

export function swapBannerFacts(report: QueueSwapFeedDTO | null): SwapBannerFacts | null {
  if (report === null || report.count === 0) return null;
  const newest = newestSwap(report.swaps);
  if (newest === null) return null;

  const sentence =
    report.count === 1
      ? '1 download trocou de torrent nas últimas 24 h'
      : `${report.count} downloads trocaram de torrent nas últimas 24 h`;
  const dominant = dominantSwapReason(report.swaps);
  const label = dominant === null ? null : queueSwapReasonLabel(dominant);

  return { text: label === null ? sentence : `${sentence} — ${label}`, newest };
}

/**
 * The chain the page-level modal shows: the row when the queue still lists it (its title is the
 * screen's own), the swap's own copy otherwise — the newest swap may already be off the list.
 */
export function historyTargetOf(
  items: readonly QueueItemDTO[] | null,
  newest: QueueSwapFeedEntryDTO,
): TorrentHistoryTarget {
  const row = items?.find((entry) => entry.id === newest.downloadId) ?? null;
  if (row === null) {
    return {
      queueItemId: newest.downloadId,
      seriesTitle: newest.seriesTitle,
      season: newest.season,
      episodes: newest.episodes,
    };
  }
  return {
    queueItemId: row.id,
    seriesTitle: row.series.title,
    season: row.season,
    episodes: row.episodes,
  };
}
