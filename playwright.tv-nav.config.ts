import { defineConfig } from '@playwright/test';

/**
 * The TV navigation contract: what every arrow key really does, measured in Chromium.
 *
 * Separate from `playwright.config.ts` on purpose. The visual contract measures 13 routes at three
 * viewports with one worker, because its numbers must not move; this one walks four screens at the
 * television's 1920×1080, reloading a document per measurement, and its cost is spread over two
 * workers (the screens are independent). Sharing the config would force one of the two trade-offs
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
    baseURL: 'http://localhost:5300',
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    { name: 'tv', use: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
  ],
  webServer: {
    command: 'npx vite --port 5300 --strictPort',
    cwd: 'apps/web',
    url: 'http://localhost:5300',
    reuseExistingServer: true,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
