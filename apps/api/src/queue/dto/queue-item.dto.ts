import { basename } from 'node:path';
import type {
  QueueFileInfo,
  QueueItem,
  QueueItemTranslation,
  QueueState,
  QueueSwapSummary,
  QueueTransition,
  Release,
} from '../../db/types.js';
import { isActiveQueueState, queuePhaseOf } from '../../db/types.js';
import type { QueuePhase } from '../../db/types.js';

/**
 * Response shape of the queue endpoints. Mirrors `QueueItemDTO` in docs/contracts.md field for
 * field; the queue row's magnet/torrent_url/info_hash stay internal because the contract does not
 * expose them (they exist so a retry can republish the event).
 *
 * T9.12 adds the three fields that make a row readable: `series` (the romanised title the FK
 * guarantees), `source` (the release provenance, `null` only after `ON DELETE SET NULL`) and
 * `timeline` (the first transition into each state). T26.1 adds the two the screen was missing:
 * `files`, the imported library file of every episode the row covers (empty, never `null`, while
 * nothing imported), and `translation`, the latest `subtitle.status` the hub delivered for that row
 * (`null` until one arrives).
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

/** One imported library file of a row, ordered by episode (T26.1). */
export interface QueueFileInfoDto {
  episode: number;
  /** `basename(path)` — the name the screen prints, without the library root. */
  name: string;
  /** Bytes of the library file, not of the torrent. */
  size: number;
  path: string;
}

/**
 * The latest translation the hub reported for the row (T26.1). `status` is the translator's own
 * vocabulary; `at` is when the delivery arrived, and `reason` is its message when it did not
 * translate (`skipped`, `failure`).
 */
export interface QueueTranslationDto {
  status: 'ok' | 'skipped' | 'failure';
  at: string;
  reason: string | null;
}

export interface QueueItemDto {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state: QueueState;
  /**
   * The row as the screens read it (T71): the pipeline state with the player's preparation leg
   * folded in — `queued → preparing → downloading → importing → imported`, or `failed` with
   * `prepareError` as the reason. Always present, so a client never has to derive it.
   */
  phase: QueuePhase;
  /** Why the preparation failed (`player_unavailable`, …); `null` while it did not. */
  prepareError: string | null;
  attempts: number;
  lastError: string | null;
  /** Episodes whose library file was deleted after this row imported them (T25.1). */
  removedEpisodes: number[];
  /** When the torrent payload under the download dir was deleted from the queue (T25.1). */
  downloadRemovedAt: string | null;
  /**
   * When the user paused the download (T43); `null` when it is not paused. The row keeps its
   * `published`/`downloading` state — pausing is a property of the torrent, not a new state.
   */
  pausedAt: string | null;
  /** Root download id of the watchdog chain; the row's own id when it is the root (T28.3). */
  chainId: string;
  /**
   * The watchdog swaps this row is still upstream of (T28.3), or `null` when none happened at or
   * after it. `count` counts swaps whose dropped row is in the same chain with
   * `swap_index >= this row's`; `reason`/`at` are the newest of them.
   */
  swap: { count: number; reason: string; at: string } | null;
  createdAt: string;
  updatedAt: string;
  series: QueueSeriesDto;
  source: QueueSourceDto | null;
  timeline: QueueTimelineEntryDto[];
  /** Imported library files of the row's episodes, ascending; `[]` while nothing imported. */
  files: QueueFileInfoDto[];
  translation: QueueTranslationDto | null;
  transitions?: QueueTransitionDto[];
}

/** Everything the service already has when it builds a DTO; no extra query is implied here. */
export interface QueueItemContext {
  seriesTitle: string;
  release: Release | null;
  transitions: QueueTransition[];
  /**
   * The files join of the row (T26.1), read once for the whole list by the service. Absent means
   * nothing imported yet — a freshly grabbed row and the grab response both leave it out.
   */
  files?: readonly QueueFileInfo[];
  /** The latest delivery for this row (T26.1); absent or `null` when nothing arrived. */
  translation?: QueueItemTranslation | null;
  /** The chain's swaps at or after this row (T28.3); absent or `null` when none. */
  swap?: QueueSwapSummary | null;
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

/**
 * Files in episode order, named by their basename (T26.1).
 *
 * The sort is repeated here even though the query already answers in that order: the DTO is the
 * contract (`files` ascending), and a caller that builds the context by hand must not be able to
 * hand the screen a shuffled list.
 */
export const toQueueFiles = (files: readonly QueueFileInfo[]): QueueFileInfoDto[] =>
  [...files]
    .sort((left, right) => left.episode - right.episode)
    .map((file) => ({
      episode: file.episode,
      name: basename(file.path),
      size: file.size,
      path: file.path,
    }));

/**
 * The delivery as the contract spells it, or `null` (T26.1). `status` is passed through verbatim:
 * the translator is the only producer and its vocabulary is `ok|skipped|failure`, so the api
 * records what it was told instead of inventing a status for a value it does not know.
 */
export const toQueueTranslation = (
  translation: QueueItemTranslation | null,
): QueueTranslationDto | null =>
  translation === null
    ? null
    : {
        status: translation.status as QueueTranslationDto['status'],
        at: translation.at,
        reason: translation.reason,
      };

/** Domain queue item + context → HTTP shape; `transitions` is attached when the caller has it. */
export const toQueueItemDto = (item: QueueItem, context: QueueItemContext): QueueItemDto => ({
  id: item.id,
  seriesId: item.seriesId,
  releaseId: item.releaseId,
  season: item.season,
  episodes: [...item.episodes],
  state: item.state,
  phase: queuePhaseOf(item.state, item.prepareState ?? null),
  prepareError: item.prepareError ?? null,
  attempts: item.attempts,
  lastError: item.lastError,
  removedEpisodes: [...(item.removedEpisodes ?? [])],
  downloadRemovedAt: item.downloadRemovedAt ?? null,
  /*
   * Only an in-flight row can be paused (T43). A marker left on a terminal row — a cancel after a
   * pause, or an import that landed while the torrent was stopped — is not shown: the API never
   * says "paused" about a download that no longer exists.
   */
  pausedAt: isActiveQueueState(item.state) ? (item.pausedAt ?? null) : null,
  chainId: item.chainId ?? item.id,
  swap:
    context.swap === null || context.swap === undefined
      ? null
      : {
          count: context.swap.count,
          reason: context.swap.reason,
          at: context.swap.at,
        },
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
  files: toQueueFiles(context.files ?? []),
  translation: toQueueTranslation(context.translation ?? null),
});
