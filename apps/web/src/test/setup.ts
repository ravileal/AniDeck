/**
 * Global setup for every `apps/web` spec (registered in `vite.config.ts` under `test.setupFiles`).
 *
 * testing-library gives each `waitFor` / `findBy*` a 1 s budget by default. Under the gate the
 * `api`, `web` and `indexers` suites run in parallel on the same host, so a resolved fetch plus the
 * React commit that renders it can take longer than that and a healthy spec fails on the clock
 * instead of on its assertion. Raising the budget here — not one spec at a time — keeps every wait
 * in `src/**` on the same number, so a whole class of "passes alone, red in the gate" flakes
 * disappears without touching the assertions.
 *
 * What this does NOT change: the assertion, the number of attempts, or the verdict. There is no
 * retry, and a spec that genuinely never produces the expected state still fails — it just spends
 * `asyncUtilTimeout` proving it instead of 1 s.
 */
import { afterEach } from 'vitest';
import { configure } from '@testing-library/react';
import { resetApiCacheForTests } from '../state/useApi';
import { resetShelfEpisodesCacheForTests } from '../tv/shelf-screen/useShelfEpisodes';

configure({
  // Budget for `waitFor` and for the `findBy*` queries that do not pass their own `timeout`.
  // A spec that needs more than this for real work passes an explicit `{ timeout }` and says why.
  asyncUtilTimeout: 4000,
});

afterEach(() => {
  resetApiCacheForTests();
  resetShelfEpisodesCacheForTests();
});
