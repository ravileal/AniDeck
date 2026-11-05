import type { QueueItem, QueueState, QueueTransition, Release } from '../../db/types.js';

/**
 * Response shape of the queue endpoints. Mirrors `QueueItemDTO` in docs/contracts.md field for
 * field; the queue row's magnet/torrent_url/info_hash stay internal because the contract does not
 * expose them (they exist so a retry can republish the event).
 *
 * T9.12 adds the three fields that make a row readable: `series` (the romanised title the FK
 * guarantees), `source` (the release provenance, `null` only after `ON DELETE SET NULL`) and
 * `timeline` (the first transition into each state). `translation` is reserved for the subtitle
 * pipeline and stays `null` in v1: nothing tracks a translation yet, so the API never invents one.
 *
 * `transitions` is optional in the contract and included here: the POST response doubles as the
 * audit trail, and each row carries the hub event id that caused it.
 */
export interface QueueTransitionDto {
  from: QueueState | null;
  to: QueueState;
  eventId: number | null;
  at: string;
}

export interface QueueSeriesDto {
  id: number;
  title: string;
}

export interface QueueSourceDto {
  indexer: string;
  title: string;
  /** `releases.guid` when it is an absolute http(s) URL; otherwise `null` (never a dead link). */
  pageUrl: string | null;
  infoHash: string | null;
  size: number;
  category: string | null;
}

export interface QueueTimelineEntryDto {
  state: QueueState;
  at: string;
}

export interface QueueItemDto {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state: QueueState;
  attempts: number;
  lastError: string | null;
  /** Episodes whose library file was deleted after this row imported them (T25.1). */
  removedEpisodes: number[];
  /** When the torrent payload under the download dir was deleted from the queue (T25.1). */
  downloadRemovedAt: string | null;
  createdAt: string;
  updatedAt: string;
  series: QueueSeriesDto;
  source: QueueSourceDto | null;
  timeline: QueueTimelineEntryDto[];
  translation: null;
  transitions?: QueueTransitionDto[];
}

/** Everything the service already has when it builds a DTO; no extra query is implied here. */
export interface QueueItemContext {
  seriesTitle: string;
  release: Release | null;
  transitions: QueueTransition[];
}

export const toQueueTransitionDto = (transition: QueueTransition): QueueTransitionDto => ({
  from: transition.from,
  to: transition.to,
  eventId: transition.eventId,
  at: transition.at,
});

/**
 * A guid is only a page URL when it parses as an absolute http(s) URL. Untrusted relative paths and
 * `urn:btih:` identifiers become `null` so the UI never renders a dead link.
 */
export const torrentPageUrl = (guid: string): string | null => {
  try {
    const url = new URL(guid);
    return url.protocol === 'http:' || url.protocol === 'https:' ? guid : null;
  } catch {
    return null;
  }
};

/**
 * First transition into each state, in id order. A retry writes `failed → queued` and the grab
 * writes `published → published` event-id rows; keeping only the first `to` means the timestamp a
 * user sees is when the item really entered that state, not when the audit row was appended.
 */
export const toQueueTimeline = (transitions: QueueTransition[]): QueueTimelineEntryDto[] => {
  const seen = new Set<QueueState>();
  const timeline: QueueTimelineEntryDto[] = [];
  for (const transition of transitions) {
    if (seen.has(transition.to)) continue;
    seen.add(transition.to);
    timeline.push({ state: transition.to, at: transition.at });
  }
  return timeline;
};

/** Domain queue item + context → HTTP shape; `transitions` is attached when the caller has it. */
export const toQueueItemDto = (item: QueueItem, context: QueueItemContext): QueueItemDto => ({
  id: item.id,
  seriesId: item.seriesId,
  releaseId: item.releaseId,
  season: item.season,
  episodes: [...item.episodes],
  state: item.state,
  attempts: item.attempts,
  lastError: item.lastError,
  removedEpisodes: [...(item.removedEpisodes ?? [])],
  downloadRemovedAt: item.downloadRemovedAt ?? null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  series: { id: item.seriesId, title: context.seriesTitle },
  source:
    context.release === null
      ? null
      : {
          indexer: context.release.indexer,
          title: context.release.title,
          pageUrl: torrentPageUrl(context.release.guid),
          infoHash: context.release.infoHash,
          size: context.release.size,
          category: context.release.category,
        },
  timeline: toQueueTimeline(context.transitions),
  translation: null,
});
