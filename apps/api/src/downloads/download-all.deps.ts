/**
 * What the bulk download works with: the database whose rows it walks, the release search it
 * refreshes once per series, and the grab path it shares with the single-episode route.
 *
 * The four repositories are read from the context (one object, the same one the api opened) instead
 * of being injected one by one — `download-all.plan.ts` already owns the decisions, so this class
 * only needs the row sources and the two collaborators it calls.
 */
import type { DatabaseContext } from '../db/index.js';
import type { GrabService } from '../queue/grab.service.js';
import type { ReleasesService } from '../releases/releases.service.js';

export interface DownloadAllDeps {
  readonly database: DatabaseContext;
  readonly releaseSearch: ReleasesService;
  readonly grabs: GrabService;
}
