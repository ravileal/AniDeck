import { defineConfig } from '@playwright/test';

/**
 * The dev server both browser suites share, and the port it listens on.
 *
 * 5300 is the port every checkout uses; `VISUAL_PORT` lets a worktree whose neighbour already holds
 * it run the same contract on a private port. Without it, `reuseExistingServer` attaches to the
 * other checkout's Vite and measures screens that are not this tree's — silently.
 */
const PORT = Number(process.env.VISUAL_PORT ?? 5300);
const BASE_URL = `http://localhost:${String(PORT)}`;

/**
 * The TV navigation contract: what every arrow key really does, measured in Chromium.
 *
 * Separate from `playwright.config.ts` on purpose. The visual contract measures 13 routes at three
 * viewports with one worker, because its numbers must not move; this one walks four screens at the
 * television's 1920×1080, reloading a document per measurement, and its cost is spread over two
 * workers (the screens are independent). Four workers were tried and measured slower — 922–955 s
 * against the ~310 s baseline, with 900 s timeouts in the player tests under contention on the
 * single shared Vite. Sharing the config would force one of the two trade-offs
 * on the other.
 *
 * The dev server is the same Vite the visual contract uses, on the same port, so `VISUAL=1 pnpm
 * gate` starts it once: `reuseExistingServer` means the second suite attaches to the server the
 * first one left running.
 */
export default defineConfig({
  testDir: 'tests/tv-nav',
  fullyParallel: true,
  workers: 2,
  timeout: 900_000,
  expect: { timeout: 10_000 },
  forbidOnly: true,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    { name: 'tv', use: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
  ],
  webServer: {
    command: `npx vite --port ${String(PORT)} --strictPort`,
    cwd: 'apps/web',
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
