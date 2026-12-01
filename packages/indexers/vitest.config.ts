import { defineConfig } from 'vitest/config';

/**
 * The package has no source aliases and no browser code, so the default resolution is enough. The
 * explicit `include` keeps `src/**` colocated specs and `test/**` fixtures in the run, and the
 * coverage entry pins the plan's threshold: `parse.ts` + `score.ts` must stay at ≥90% lines and
 * branches (`pnpm nx test indexers --coverage`).
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/parse.ts', 'src/parse/**/*.ts', 'src/score.ts', 'src/score/**/*.ts'],
      thresholds: {
        lines: 90,
        branches: 90,
      },
    },
  },
});
