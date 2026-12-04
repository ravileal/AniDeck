import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const fromRoot = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  plugins: [react()],
  // The shared domain values are read from their `src`, exactly as `apps/api`'s vitest config does:
  // the workspace package is not built in this repo, so resolving it through `dist` would make the
  // dev server and the test run depend on a prior `nx build`.
  resolve: {
    alias: {
      '@ravileal/anime-tracker-domain/episodic-formats': fromRoot(
        '../../packages/domain/src/episodic-formats.ts',
      ),
    },
  },
  server: {
    port: 8480,
    strictPort: true,
    // dev only: in the sandbox the api serves the built bundle, so there is no second server in prod
    proxy: {
      '/api': process.env.API_URL ?? 'http://127.0.0.1:8481',
      '/health': process.env.API_URL ?? 'http://127.0.0.1:8481',
      '/config': process.env.API_URL ?? 'http://127.0.0.1:8481',
      // The player's own origin path (`player.proxy.ts`): in production the api serves it, so the
      // dev server forwards it to the player the same way. Without this, a `*.localhost` stack
      // would play only on the machine that runs the stack — the bug this path exists to fix.
      '/player': {
        target: process.env.PLAYER_URL ?? 'http://127.0.0.1:8498',
        rewrite: (path: string) => path.replace(/^\/player/, ''),
      },
    },
  },
  preview: {
    port: 8480,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    // One place for the async wait budget (testing-library's default is 1 s): see src/test/setup.ts.
    setupFiles: ['./src/test/setup.ts'],
    globals: false,
    // Per-test ceiling. It is not a wait budget: it only has to be large enough for a spec whose
    // waits legitimately chain (several `waitFor`s, each with the global 4 s budget) plus its own
    // synchronous work, so that a slow spec fails on its assertion instead of on the runner clock.
    testTimeout: 15_000,
  },
});
