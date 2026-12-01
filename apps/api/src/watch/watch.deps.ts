/**
 * What the watch route works with once the release selection owns its own port.
 *
 * `WatchReleaseSelector` (`watch.select.ts`) is the one collaborator that reads `ReleasesService`
 * — the stored rows first, one indexer refresh when they cover nothing — so the port is injected
 * there instead of being carried by the route. What remains here is the episode list, the queue
 * row, the grab path, the player answer and the background preparation.
 */
import type { QueueRepository } from '../db/ports.js';
import type { PlayerService } from '../player/player.service.js';
import type { GrabService } from '../queue/grab.service.js';
import type { SeriesService } from '../series/series.service.js';
import type { WatchPreparer } from './watch.preparer.js';

export interface WatchDeps {
  readonly series: SeriesService;
  readonly player: PlayerService;
  readonly grabs: GrabService;
  readonly queue: QueueRepository;
  readonly preparer: WatchPreparer;
}
