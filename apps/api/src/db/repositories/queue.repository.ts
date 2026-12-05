import type { Knex } from 'knex';
import type { QueueRepository } from '../ports.js';
import type {
  DownloadSwap,
  ImportedFileEpisode,
  NewDownloadSwap,
  NewQueueItem,
  PrepareState,
  QueueFileInfo,
  QueueHealthUpdate,
  QueueItem,
  QueueItemTranslation,
  QueueItemWithContext,
  QueueItemWithTransitions,
  QueueState,
  QueueSwapSummary,
  QueueTransition,
  QueueTransitionOptions,
} from '../types.js';
import { QueueBlocklistStore } from './queue/queue-blocklist.store.js';
import { QueueFileStore } from './queue/queue-files.store.js';
import { QueueItemQueries } from './queue/queue-items.query.js';
import { QueueItemWrites } from './queue/queue-items.write.js';
import { QueueSwapStore } from './queue/queue-swaps.store.js';
import { QueueTransitionStore } from './queue/queue-transitions.store.js';
import { QueueTranslationStore } from './queue/queue-translations.store.js';

/**
 * knex implementation of `QueueRepository`.
 *
 * The port is one interface because its callers — the queue screen, the watchdog, the importer —
 * do not care how many tables answer a call. The implementation is one store per concern:
 *
 * - `QueueItemQueries` — the reads of `queue_items`, including the joined projection;
 * - `QueueItemWrites` — every mutation, its validation and its transition row;
 * - `QueueSwapStore` — the watchdog's `download_swaps` audit and feed;
 * - `QueueTransitionStore` — the append-only history;
 * - `QueueBlocklistStore` — the refused infohashes;
 * - `QueueFileStore` — the imported library files;
 * - `QueueTranslationStore` — the subtitle status per file.
 *
 * Each store receives the same client and the same invalidation hook, so the behaviour is the one
 * the single class had: same SQL, same parameter order, same transaction boundaries, and the
 * listener is still called once per DTO-affecting write, from the store that performed it.
 */
export class KnexQueueRepository implements QueueRepository {
  private mutationListener: (() => void) | null = null;
  private readonly items: QueueItemQueries;
  private readonly writes: QueueItemWrites;
  private readonly swaps: QueueSwapStore;
  private readonly transitions: QueueTransitionStore;
  private readonly blocklist: QueueBlocklistStore;
  private readonly files: QueueFileStore;
  private readonly translations: QueueTranslationStore;

  constructor(db: Knex) {
    // The hook is bound here, once: a store built later still reports through this repository.
    const notify = (): void => this.mutated();
    this.items = new QueueItemQueries(db, notify);
    // The writes read their rows back through this repository's own `findById`, the method the
    // single-class version called — so every read-back is the same call, and the same seam.
    this.writes = new QueueItemWrites(db, notify, this);
    this.swaps = new QueueSwapStore(db, notify);
    this.transitions = new QueueTransitionStore(db, notify);
    this.blocklist = new QueueBlocklistStore(db, notify);
    this.files = new QueueFileStore(db, notify);
    this.translations = new QueueTranslationStore(db, notify);
  }

  /** T29.1: the queue screen is push-only, so the repository reports every DTO-affecting write. */
  onMutation(listener: () => void): void {
    this.mutationListener = listener;
  }

  /**
   * Reports one write that may have changed the DTO.
   *
   * The guard lives here, in the one hook every store was handed: the write already happened, so a
   * throwing listener must never turn a committed row into an error the caller has to retry.
   */
  private mutated(): void {
    try {
      this.mutationListener?.();
    } catch {
      // Reporting is best-effort: the write already happened and must not be rolled back by it.
    }
  }

  // ---- queue_items: reads ---------------------------------------------------------------------

  findById(id: string): Promise<QueueItem | null> {
    return this.items.findById(id);
  }

  /** The row plus its history; `null` only when the row itself is gone (one extra query). */
  async findByIdWithTransitions(id: string): Promise<QueueItemWithTransitions | null> {
    const item = await this.items.findById(id);
    if (!item) return null;
    return { ...item, transitions: await this.transitions.listTransitions(id) };
  }

  list(filter: { state?: QueueState } = {}): Promise<QueueItem[]> {
    return this.items.list(filter);
  }

  listWithContext(filter: { state?: QueueState } = {}): Promise<QueueItemWithContext[]> {
    return this.items.listWithContext(filter);
  }

  listBySeriesWithContext(seriesId: number): Promise<QueueItemWithContext[]> {
    return this.items.listBySeriesWithContext(seriesId);
  }

  findActiveByRelease(releaseId: number): Promise<QueueItem | null> {
    return this.items.findActiveByRelease(releaseId);
  }

  findActiveByEpisode(
    seriesId: number,
    season: number,
    episode: number,
  ): Promise<QueueItem | null> {
    return this.items.findActiveByEpisode(seriesId, season, episode);
  }

  listByChainWithContext(chainId: string): Promise<QueueItemWithContext[]> {
    return this.items.listByChainWithContext(chainId);
  }

  count(): Promise<number> {
    return this.items.count();
  }

  // ---- queue_items: writes --------------------------------------------------------------------

  create(input: NewQueueItem): Promise<QueueItem> {
    return this.writes.create(input);
  }

  transition(
    id: string,
    to: QueueState,
    options: QueueTransitionOptions = {},
  ): Promise<QueueItem | null> {
    return this.writes.transition(id, to, options);
  }

  setEpisodes(
    id: string,
    episodes: number[],
    options: { lastError?: string | null } = {},
  ): Promise<QueueItem | null> {
    return this.writes.setEpisodes(id, episodes, options);
  }

  markEpisodeRemoved(id: string, episodeNumber: number): Promise<QueueItem | null> {
    return this.writes.markEpisodeRemoved(id, episodeNumber);
  }

  clearEpisodeRemoved(seriesId: number, season: number, episodeNumber: number): Promise<number> {
    return this.writes.clearEpisodeRemoved(seriesId, season, episodeNumber);
  }

  markDownloadRemoved(id: string, at: string): Promise<QueueItem | null> {
    return this.writes.markDownloadRemoved(id, at);
  }

  markPaused(id: string, at: string | null): Promise<QueueItem | null> {
    return this.writes.markPaused(id, at);
  }

  markJumped(id: string, at: string): Promise<QueueItem | null> {
    return this.writes.markJumped(id, at);
  }

  markPrepareState(
    id: string,
    state: PrepareState,
    error: string | null = null,
  ): Promise<QueueItem | null> {
    return this.writes.markPrepareState(id, state, error);
  }

  updateHealth(id: string, update: QueueHealthUpdate): Promise<QueueItem | null> {
    return this.writes.updateHealth(id, update);
  }

  adoptIntoChain(
    id: string,
    chain: { chainId: string; swapIndex: number; swapReason: string },
  ): Promise<QueueItem | null> {
    return this.writes.adoptIntoChain(id, chain);
  }

  // ---- download_swaps -------------------------------------------------------------------------

  recordSwap(input: NewDownloadSwap): Promise<DownloadSwap> {
    return this.swaps.recordSwap(input);
  }

  listSwapsSince(since: string, limit: number): Promise<DownloadSwap[]> {
    return this.swaps.listSwapsSince(since, limit);
  }

  listSwapsByChain(chainId: string): Promise<DownloadSwap[]> {
    return this.swaps.listSwapsByChain(chainId);
  }

  findSwapSummaries(
    items: readonly Pick<QueueItem, 'id' | 'chainId' | 'swapIndex'>[],
  ): Promise<Map<string, QueueSwapSummary>> {
    return this.swaps.findSwapSummaries(items);
  }

  countSwapsInChain(chainId: string): Promise<number> {
    return this.swaps.countSwapsInChain(chainId);
  }

  // ---- blocklist ------------------------------------------------------------------------------

  listBlockedInfoHashes(seriesId: number): Promise<string[]> {
    return this.blocklist.listBlockedInfoHashes(seriesId);
  }

  blockInfoHash(input: {
    infoHash: string;
    seriesId: number;
    releaseId: number | null;
    reason: string;
    at: string;
  }): Promise<void> {
    return this.blocklist.blockInfoHash(input);
  }

  unblockSeries(seriesId: number, reason: string): Promise<number> {
    return this.blocklist.unblockSeries(seriesId, reason);
  }

  // ---- transitions ----------------------------------------------------------------------------

  listTransitions(id: string): Promise<QueueTransition[]> {
    return this.transitions.listTransitions(id);
  }

  listTransitionsFor(ids: string[]): Promise<Map<string, QueueTransition[]>> {
    return this.transitions.listTransitionsFor(ids);
  }

  // ---- imported files and translations --------------------------------------------------------

  listImportedFiles(
    items: readonly Pick<QueueItem, 'id' | 'seriesId' | 'season' | 'episodes'>[],
  ): Promise<Map<string, QueueFileInfo[]>> {
    return this.files.listImportedFiles(items);
  }

  findEpisodeByFile(file: string): Promise<ImportedFileEpisode | null> {
    return this.files.findEpisodeByFile(file);
  }

  recordTranslation(input: {
    downloadId: string;
    status: string;
    reason: string | null;
    file: string;
    at: string;
  }): Promise<void> {
    return this.translations.recordTranslation(input);
  }

  findTranslations(downloadIds: string[]): Promise<Map<string, QueueItemTranslation>> {
    return this.translations.findTranslations(downloadIds);
  }
}
