/**
 * What a grab needs: one database it already queries directly (the blocklist), the hub it
 * publishes to, the clock it wakes and the config that shapes the payload.
 *
 * The three repositories are read from that same database rather than injected one by one — the
 * grab has always held the context (`DATABASE_CONTEXT`) for the blocklist lookup, so asking it for
 * `releases`, `series` and `queue` as four separate providers never described four collaborators.
 */
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import type { DatabaseContext } from '../db/index.js';
import type { OutboxService } from './outbox.service.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

export interface GrabDeps {
  readonly database: DatabaseContext;
  readonly publisher: EventPublisherPort;
  readonly clock: TorrentWatchdogClock;
  readonly config: AppConfig;
  /** Spec 59: atomic queue+outbox enqueue and the immediate fast-path delivery. */
  readonly outbox: OutboxService;
}
