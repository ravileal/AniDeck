/**
 * Wiring of the watch route: one `WatchDeps` value for the route itself, the selector on its own
 * port, and the background preparation.
 *
 * `WatchReleaseSelector` is its own provider because it is the only thing that reads
 * `ReleasesService`; giving the route that port just to construct the selector would put a
 * collaborator in the service that the service never calls.
 */
import type { Provider } from '@nestjs/common';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import { PlayerService } from '../player/player.service.js';
import { GrabService } from '../queue/grab.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { SeriesService } from '../series/series.service.js';
import type { WatchDeps } from './watch.deps.js';
import { WatchPreparer } from './watch.preparer.js';
import { WatchReleaseSelector } from './watch.select.js';
import { WatchService } from './watch.service.js';

export const WATCH_DEPS = Symbol('WATCH_DEPS');

export const watchProviders: Provider[] = [
  {
    provide: WATCH_DEPS,
    inject: [SeriesService, PlayerService, GrabService, QUEUE_REPOSITORY, WatchPreparer],
    useFactory: (
      series: SeriesService,
      player: PlayerService,
      grabs: GrabService,
      queue: QueueRepository,
      preparer: WatchPreparer,
    ): WatchDeps => ({ series, player, grabs, queue, preparer }),
  },
  {
    provide: WatchReleaseSelector,
    inject: [ReleasesService],
    useFactory: (releases: ReleasesService): WatchReleaseSelector =>
      new WatchReleaseSelector(releases),
  },
  {
    provide: WatchService,
    inject: [WATCH_DEPS, WatchReleaseSelector],
    useFactory: (deps: WatchDeps, selector: WatchReleaseSelector): WatchService =>
      new WatchService(deps, selector),
  },
];
