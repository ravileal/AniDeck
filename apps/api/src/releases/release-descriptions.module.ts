import type { Provider } from '@nestjs/common';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import {
  RELEASE_DESCRIPTION_FETCHER,
  ReleaseDescriptionsService,
  defaultDescriptionFetcher,
} from './release-descriptions.service.js';

/**
 * Description enrichment, shared by the two callers that score releases (task T14.1).
 *
 * One provider for the page reader so a test can inject a fake URL → text table, and one service so
 * the refresh and the preview share the same cache, cap and failure policy. Both feature modules
 * import **this** module instead of re-declaring the provider, or Nest would build a second cache
 * client behind the same table.
 */
export const releaseDescriptionProvider: Provider = {
  provide: RELEASE_DESCRIPTION_FETCHER,
  useValue: defaultDescriptionFetcher,
};

@Module({
  imports: [DatabaseModule],
  providers: [ReleaseDescriptionsService, releaseDescriptionProvider],
  exports: [ReleaseDescriptionsService],
})
export class ReleaseDescriptionsModule {}
