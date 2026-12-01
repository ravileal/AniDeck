import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Vitest resolves the workspace libraries through their `src` (not their built `dist`) so the api
 * tests never depend on a prior `nx build`. Nest DI in tests must use explicit `@Inject(TOKEN)`
 * decorators: vite/esbuild cannot emit `design:paramtypes` metadata, so constructor-type injection
 * silently yields `undefined` under test.
 */
const fromRoot = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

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
  },
});
