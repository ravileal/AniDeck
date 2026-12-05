import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Vitest resolves the workspace libraries through their `src` (not their built `dist`) so the api
 * tests never depend on a prior `nx build`. Nest DI in tests must use explicit `@Inject(TOKEN)`
 * decorators: vite/esbuild cannot emit `design:paramtypes` metadata, so constructor-type injection
 * silently yields `undefined` under test.
 */
const fromRoot = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

/** A positive integer from the environment; anything unparseable keeps the default. */
const intFromEnv = (name: string, fallback: number, min: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
};

export default defineConfig({
  resolve: {
    alias: {
      // The narrower entry point first: vite's string aliases match by prefix, so the root entry
      // below would otherwise rewrite `/episodic-formats` into `index.ts/episodic-formats`.
      '@ravileal/anime-tracker-domain/episodic-formats': fromRoot(
        '../../packages/domain/src/episodic-formats.ts',
      ),
      '@ravileal/anime-tracker-domain': fromRoot('../../packages/domain/src/index.ts'),
      '@ravileal/anime-tracker-indexers': fromRoot('../../packages/indexers/src/index.ts'),
      '@ravileal/anime-tracker-event-hub': fromRoot('../../packages/event-hub/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    globals: false,
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    /**
     * 15 s per test, not vitest's 5 s default.
     *
     * These are integration specs: each one boots the whole `AppModule` (config + migrations + the
     * services), and the three slowest measure 3.9–4.8 s on a cold cache — 20 % of headroom against
     * a 5 s clock. The gate runs this project next to four others (`api`, `web`, `indexers`,
     * `domain`, `event-hub`), which measured 2× the solo duration for the same tree, so a test that
     * fits alone crosses the line under load and `Nx` then reports the task as flaky. This is a wall
     * clock for a whole boot, not a quality bar: a failing assertion still fails at once, and only
     * something that genuinely hangs waits the full window.
     */
    testTimeout: intFromEnv('API_TEST_TIMEOUT_MS', 15_000, 1_000),
    /** Before/after hooks boot and tear down the same AppModule; give them the same room. */
    hookTimeout: intFromEnv('API_HOOK_TIMEOUT_MS', 30_000, 1_000),
    /**
     * Four forks, not one per half-core.
     *
     * The default (`availableParallelism / 2`, 6 here) times five Nx projects is 30 forked processes
     * on 12 cores: every spec's boot competes with the other projects' boots, which is the load that
     * pushed the slow specs past 5 s. Four keeps this project inside its own share of the machine
     * and the suite still runs files in parallel.
     */
    maxWorkers: intFromEnv('API_TEST_MAX_WORKERS', 4, 1),
  },
});
