import { defineConfig } from '@playwright/test';

/**
 * The television animations contract: six `@keyframes`, measured on the CSS the browser actually
 * publishes.
 *
 * Separate from `playwright.config.ts` and `playwright.tv-nav.config.ts` for one reason: the proof
 * is about the *built* stylesheet. The dev server rewrites and serves the sources, so a rule that
 * only works before minification could pass there; this config builds `apps/web` and serves the
 * `dist` output with `vite preview`, which is the closest local copy of what a viewer downloads.
 * That is also why it gets its own port (5331 by default, overridable with `TV_ANIM_PORT`) and does
 * not reuse a server that happens to be listening: attaching to somebody else's Vite would measure
 * a stylesheet that is not this tree's build.
 *
 * One project at 1920×1080, one worker: animations do not depend on the viewport, and six states ×
 * two motion preferences are measured through sheets of route interception, so concurrency would
 * only add paint contention to the timings being read.
 */
const PORT = Number(process.env.TV_ANIM_PORT ?? 5331);
const BASE_URL = `http://localhost:${String(PORT)}`;

export default defineConfig({
  testDir: 'tests/tv-anim',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: true,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [{ name: '1920x1080', use: { viewport: { width: 1920, height: 1080 } } }],
  webServer: {
    command: `npx vite build && npx vite preview --port ${String(PORT)} --strictPort`,
    cwd: 'apps/web',
    url: BASE_URL,
    // Never reuse: the server must be the preview of the build this command just made.
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
