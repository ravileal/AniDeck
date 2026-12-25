import type { DescriptionCacheRepository, SettingsRepository } from './ports.cache.js';
import type {
  EpisodeProgressRepository,
  EpisodeRepository,
  SeriesRepository,
} from './ports.series.js';
import type { QueueRepository } from './ports.queue.js';
import type { ReleaseRepository } from './ports.release.js';

/**
 * Repository ports (task T1.1). Later phases (metadata, indexers, queue, importer) depend on these
 * interfaces, never on knex or on table shapes — every method takes and returns domain types.
 *
 * `null` means "not found"; `false` from a delete means "nothing matched". Methods that persist a
 * queue state validate it against the plan enum and throw `InvalidQueueStateError` before writing.
 *
 * The interfaces themselves live one file per subject — `ports.series.ts` (library and playback),
 * `ports.release.ts` (the feed), `ports.queue.ts` (downloads) and `ports.cache.ts` (the page and
 * settings stores) — and this module re-exports all of them, so `./ports.js` remains the one import
 * a consumer needs.
 */
export type {
  EpisodeProgressRepository,
  EpisodeRepository,
  SeriesRepository,
} from './ports.series.js';
export type { ReleaseRepository } from './ports.release.js';
export type {
  OutboxRepository,
  PendingPlayerSession,
  PendingPlayerSessionsRepository,
  QueueRepository,
} from './ports.queue.js';
export type {
  CachedDescription,
  DescriptionCacheRepository,
  SettingsRepository,
} from './ports.cache.js';
export type { TranslationJobsRepository } from './ports.translation.js';

/** Everything a Nest module needs to inject (see `nest.providers.ts`). */
export interface Repositories {
  readonly series: SeriesRepository;
  readonly episodes: EpisodeRepository;
  /** Playback progress per episode (T37 F5). */
  readonly progress: EpisodeProgressRepository;
  readonly releases: ReleaseRepository;
  readonly queue: QueueRepository;
  /** Durable `download.queued` outbox (spec 59). */
  readonly outbox: import('./ports.queue.js').OutboxRepository;
  readonly settings: SettingsRepository;
  readonly descriptions: DescriptionCacheRepository;
}
