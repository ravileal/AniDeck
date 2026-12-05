import { defineConfig } from '@playwright/test';

/**
 * The queue E2E browser contract (`scripts/e2e-queue.sh`), opt-in through `QUEUE_E2E=1`.
 *
 * Deliberately separate from `playwright.config.ts` (visual) and `playwright.tv-nav.config.ts`:
 * those two boot Vite themselves against the developer's checkout, while this one must attach to
 * the *disposable* stack the script started — a compiled api on its own port serving that run's
 * fixture series. It therefore has no `webServer`: the script owns the lifecycle and passes the
 * origin in `QUEUE_E2E_WEB_URL`, so a run can never attach to the sandbox or to a neighbour
 * worktree's Vite.
 *
 * Chromium only: the tag is DOM text, and the same spec must run twice in one run (`--bite`):
 * once against the branch's bundle and once against the bundle of `99194a1^`, where it has to
 * fail. One browser keeps that pair cheap and identical.
 */
const BASE_URL = process.env.QUEUE_E2E_WEB_URL ?? 'http://127.0.0.1:19099';

export default defineConfig({
  testDir: 'tests/queue-e2e',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: true,
  reporter: [['line']],
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
  ],
});
