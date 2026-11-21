import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 8480,
    strictPort: true,
    // dev only: in the sandbox the api serves the built bundle, so there is no second server in prod
    proxy: {
      '/api': process.env.API_URL ?? 'http://127.0.0.1:8481',
      '/health': process.env.API_URL ?? 'http://127.0.0.1:8481',
      '/config': process.env.API_URL ?? 'http://127.0.0.1:8481',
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
