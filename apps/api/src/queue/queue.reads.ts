/** Queue read side (T4.3, T28.3): list, detail, one chain's history and the swap feed. */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { QueueState } from '../db/types.js';
import { QUEUE_STATES, isQueueState } from '../db/types.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { toQueueItemDto, toQueueTransitionDto } from './dto/queue-item.dto.js';
import {
  toQueueHistoryItem,
  toQueueHistorySwap,
  toQueueSwapFeed,
} from './dto/queue-history.dto.js';
import type { QueueHistoryDto, QueueSwapFeedDto } from './dto/queue-history.dto.js';
import type { QueueReadDeps } from './queue.ports.js';

export class QueueReadService {
  constructor(private readonly deps: QueueReadDeps) {}

  /**
   * `GET /api/v1/queue?state=` — newest first, matching the repository's `created_at DESC, id DESC`
   * order.
   *
   * Four queries regardless of row count: the joined rows, then every transition, every imported
   * file and every translation for those ids, each in one `whereIn` (T26.1). The last two are what
   * keeps the 3 s poll flat — a file lookup per row would be N round trips per poll. The empty list
   * skips the second, third and fourth queries entirely (each repository method answers an empty map
   * without touching the database).
   */
  async list(state?: string): Promise<QueueItemDto[]> {
    const filter = state === undefined || state === '' ? {} : { state: requireQueueState(state) };
    const items = await this.deps.queue.listWithContext(filter);
    const ids = items.map((item) => item.id);
    const [transitions, files, translations, swaps] = await Promise.all([
      this.deps.queue.listTransitionsFor(ids),
      this.deps.queue.listImportedFiles(items),
      this.deps.queue.findTranslations(ids),
      this.deps.queue.findSwapSummaries(items),
    ]);
    return items.map((item) =>
      toQueueItemDto(item, {
        seriesTitle: item.seriesTitle,
        release: item.release,
        transitions: transitions.get(item.id) ?? [],
        files: files.get(item.id) ?? [],
        translation: translations.get(item.id) ?? null,
        swap: swaps.get(item.id) ?? null,
      }),
    );
  }

  /** `GET /api/v1/queue/:id` — includes the transition history with the hub event ids. */
  async detail(id: string): Promise<QueueItemDto> {
    const item = await this.deps.queue.findByIdWithTransitions(id);
    if (item === null) throw new NotFoundException({ error: 'not_found' });

    const series = await this.deps.series.findById(item.seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    const [release, files, translations, swaps] = await Promise.all([
      item.releaseId === null ? null : this.deps.releases.findById(item.releaseId),
      this.deps.queue.listImportedFiles([item]),
      this.deps.queue.findTranslations([item.id]),
      this.deps.queue.findSwapSummaries([item]),
    ]);

    return {
      ...toQueueItemDto(item, {
        seriesTitle: series.titleRomaji,
        release,
        transitions: item.transitions,
        files: files.get(item.id) ?? [],
        translation: translations.get(item.id) ?? null,
        swap: swaps.get(item.id) ?? null,
      }),
      transitions: item.transitions.map(toQueueTransitionDto),
    };
  }

  /**
   * `GET /api/v1/queue/:id/history` (T28.3): the whole watchdog chain of one download.
   *
   * Any row of the chain answers the same document; the chain id is the root's download id. The
   * rows are ascending by `swapIndex`, the swaps ascending by `at`, and `health` is the snapshot of
   * the last probe (`null` for a row that was never probed).
   */
  async history(id: string): Promise<QueueHistoryDto> {
    const item = await this.deps.queue.findById(id);
    if (item === null) throw new NotFoundException({ error: 'queue_item_not_found' });

    const chainId = item.chainId ?? item.id;
    const [items, swaps] = await Promise.all([
      this.deps.queue.listByChainWithContext(chainId),
      this.deps.queue.listSwapsByChain(chainId),
    ]);
    return {
      chainId,
      items: items.map(toQueueHistoryItem),
      swaps: swaps.map(toQueueHistorySwap),
    };
  }

  /**
   * `GET /api/v1/queue/swaps?sinceHours=&limit=` (T28.3): the notification feed, newest first.
   * `sinceHours` is clamped to 1..168 (one week) and `limit` to 1..200; a non-numeric value falls
   * back to the default instead of a 400, because a feed URL is not a query language.
   */
  async swaps(sinceHoursRaw?: string, limitRaw?: string): Promise<QueueSwapFeedDto> {
    const sinceHours = clampQuery(sinceHoursRaw, 24, 1, 168);
    const limit = clampQuery(limitRaw, 50, 1, 200);
    const since = new Date(Date.now() - sinceHours * 3_600_000).toISOString();
    const swaps = await this.deps.queue.listSwapsSince(since, limit);
    return toQueueSwapFeed(sinceHours, swaps);
  }
}

/** Unknown `?state=` is a 400, never a silent empty list. */
const requireQueueState = (value: string): QueueState => {
  if (!isQueueState(value)) {
    throw new BadRequestException(`state must be one of ${QUEUE_STATES.join(', ')}`);
  }
  return value;
};

/**
 * A bounded integer query value: missing/non-numeric answers the default, everything else is
 * clamped into the inclusive range. Used by the swap feed (T28.3).
 */
const clampQuery = (
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};
