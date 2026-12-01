import { libraryApi } from './libraryApi';
import { metaApi } from './metaApi';
import { queueApi } from './queueApi';

/**
 * Typed methods for every contract endpoint the web bundle talks to, as one object over the three
 * groups the client is split into: `api.listSeries(...)` is the same method it always was.
 */
export const api = {
  ...metaApi,
  ...libraryApi,
  ...queueApi,
};

export type ApiClient = typeof api;
