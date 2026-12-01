/**
 * `DownloadAllService` wiring: the database whose rows it walks, the release search it refreshes
 * once per series and the grab path it shares with the single-episode route.
 *
 * Kept out of the module file so the module stays a list of imports and a decorator.
 */
import type { Provider } from '@nestjs/common';
import { DATABASE_CONTEXT } from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import { GrabService } from '../queue/grab.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { DownloadAllService } from './download-all.service.js';

export const downloadAllProviders: Provider[] = [
  {
    provide: DownloadAllService,
    inject: [DATABASE_CONTEXT, ReleasesService, GrabService],
    useFactory: (
      database: DatabaseContext,
      releaseSearch: ReleasesService,
      grabs: GrabService,
    ): DownloadAllService => new DownloadAllService({ database, releaseSearch, grabs }),
  },
];
