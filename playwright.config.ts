import { defineConfig } from '@playwright/test';

/**
 * The port the contract's dev server listens on.
 *
 * 5300 is the port every checkout shares. `VISUAL_PORT` is how a worktree whose neighbour already
 * holds 5300 runs the same contract on a private port: `reuseExistingServer` would otherwise attach
 * to the *other* checkout's Vite and measure its screens while reporting them as ours, which is the
 * one failure mode a geometry baseline cannot detect by itself.
 */
const PORT = Number(process.env.VISUAL_PORT ?? 5300);
const BASE_URL = `http://localhost:${String(PORT)}`;

/**
 * The visual contract: the screens' geometry, measured in a real browser.
 *
 * jsdom has no layout, so `getComputedStyle` there only echoes inline styles — the reason three
 * purely visual regressions (a grid that lost a column, a resume card with the wrong height, a
 * title block that lost its alignment) each passed 1,350 Vitest tests. This runner measures the
 * same screens Chromium paints and compares the numbers with the committed baseline.
 *
 * Four viewports, one browser: the desktop layouts are pinned at 1280×800 and 1440×900, the two
 * widths the mockup was approved on, 1920×1080 is the television's own ruler (the 10-foot screens
 * are watched at that size, so that is where their geometry is contractual), and 3840×2160 is the
 * 4K panel a webOS set reports — the splash has to fill it without a single pixel of horizontal
 * overflow, and a layout that only holds at 1080p is a layout that breaks on the set that ships
 * with the app. Every route
 * runs in all three: the TV screens are also reachable from a desktop browser window, and pinning
 * "this route only at that size" would be a rule the product does not have. `deviceScaleFactor: 1`
 * everywhere so a measurement in CSS pixels means the same thing in every project.
 *
 * `fullyParallel: false` with a single worker because this
 * machine also builds and runs the sandbox: two Chromium instances competing for cores is how a
 * 400 ms paint turns into a timeout that looks like a layout bug. The per-test budget is therefore
 * generous (60 s) and every wait is anchored on an element, never on a guess.
 *
 * The dev server is Vite itself: no build step, so the spec measures the CSS the developer is
 * editing, and `reuseExistingServer` means a manually started server is reused instead of fought
 * over.
 */
export default defineConfig({
  testDir: 'tests/visual',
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
  projects: [
    // Named after their viewport: the baseline key is `<route>@<project name>`.
    { name: '1280x800', use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } },
    { name: '1440x900', use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
    // The TV's ruler: 1080p, the size the 10-foot layout is designed and watched at.
    { name: '1920x1080', use: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
    // The 4K panel a webOS set reports: the splash fills it, and no route may overflow sideways.
    { name: '3840x2160', use: { viewport: { width: 3840, height: 2160 }, deviceScaleFactor: 1 } },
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
