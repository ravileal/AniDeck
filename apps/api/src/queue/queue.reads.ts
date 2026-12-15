/** Queue read side (T4.3, T28.3): list, detail, one chain's history and the swap feed. */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { QueueItem, QueueState } from '../db/types.js';
import { QUEUE_STATES, isQueueState } from '../db/types.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { toQueueItemDto, toQueueTransitionDto } from './dto/queue-item.dto.js';
import {
  toQueueHistoryItem,
  toQueueHistorySwap,
  toQueueSwapFeed,
} from './dto/queue-history.dto.js';
import type { QueueHistoryDto, QueueSwapFeedDto } from './dto/queue-history.dto.js';
import { QueueCompletionRecoveryService } from './queue.completion-recovery.js';
import type { QueueReadDeps } from './queue.ports.js';

type RecoveryDeps = ConstructorParameters<typeof QueueCompletionRecoveryService>[0];

export class QueueReadService {
  private recovery: QueueCompletionRecoveryService | null = null;

  constructor(private readonly deps: QueueReadDeps & { recoveryDeps?: RecoveryDeps }) {}

  private async recover(items: readonly QueueItem[]): Promise<void> {
    const deps = this.deps.recoveryDeps;
    if (deps === undefined) return;
    this.recovery ??= new QueueCompletionRecoveryService(deps);
    await this.recovery.recover(items);
  }

  /**
   * `GET /api/v1/queue?state=` — newest first; one query per joined table, with the empty list
   * skipping all three follow-ups. Also the recovery hook: a torrent whose hook died is completed
   * here instead of waiting for a watchdog that may be paused.
   */
  async list(state?: string): Promise<QueueItemDto[]> {
    const filter = state === undefined || state === '' ? {} : { state: requireQueueState(state) };
    const items = await this.deps.queue.listWithContext(filter);
    await this.recover(items);
    const [transitions, files, translations, swaps] = await Promise.all([
      this.deps.queue.listTransitionsFor(items.map((item) => item.id)),
      this.deps.queue.listImportedFiles(items),
      this.deps.queue.findTranslations(items.map((item) => item.id)),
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

  /** `GET /api/v1/queue/:id/history` — the whole watchdog chain, keyed by any row of the chain. */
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

  /** `GET /api/v1/queue/swaps` — newest first, bounded to 1..168 h and 1..200 rows. */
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
