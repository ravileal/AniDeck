import type { Page } from '@playwright/test';
import { openRoute, settleFocus, snapshot } from '../harness';
import type { Snapshot } from '../harness';
import type { ScreenSpec } from '../screens';
import type { ArrowKey } from '../graph';

/**
 * The browser side of the interaction contract: a fresh document on a TV screen, standing on a named
 * control, with the focus memory the *arrow* suite never touches.
 *
 * The arrow suite reloads a document per measurement and never presses OK, so `tvFocusMemory` stays
 * empty and the ring always opens on the screen's own first card. This suite presses OK — and OK on
 * a shelf card is exactly what writes `anime-tracker:tv-focus:shelf`. A second measurement taken in
 * the same context would then open on the remembered card and replay its approach path from the
 * wrong stop, measuring a different control under the target's name (that is how a replay silently
 * turns "the third card" into "the fourth"). Clearing the memory *before* the navigation is what
 * makes every measurement start from the same screen; the back-memory test below keeps the memory on
 * purpose, because there the memory is the thing under test.
 */

/** The storage prefix `tvFocusMemory` writes under; read from the app's own module would need React. */
const FOCUS_KEY_PREFIX = 'anime-tracker:tv-focus:';

/** Forgets where the ring was, on the origin the document is already on. */
export async function resetFocusMemory(page: Page): Promise<void> {
  if (!page.url().startsWith('http')) return;
  await page.evaluate((prefix: string) => {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(prefix)) window.sessionStorage.removeItem(key);
    }
  }, FOCUS_KEY_PREFIX);
}

/** A document that opened with no focus memory, after the screen's own data painted. */
export async function openFresh(page: Page, spec: ScreenSpec): Promise<void> {
  await resetFocusMemory(page);
  await openRoute(page, spec);
}

/** Replays an approach path, one press at a time, settling the ring after each. */
export async function walk(page: Page, path: readonly ArrowKey[]): Promise<Snapshot> {
  for (const step of path) {
    await page.keyboard.press(step);
    await settleFocus(page);
  }
  return snapshot(page);
}

/**
 * Stands on `target`, or says why it could not.
 *
 * The message is the one a reviewer needs: the control the screen actually put the ring on, so a
 * layout change reads as "the path now lands on X" instead of a diff of boxes.
 */
export async function reach(
  page: Page,
  spec: ScreenSpec,
  target: string,
  path: readonly ArrowKey[],
): Promise<Snapshot> {
  const at = await walk(page, path);
  if (at.id !== target) {
    throw new Error(
      `${spec.name}: the approach path [${path.join(' ')}] no longer reaches "${target}" (it reached "${at.id ?? 'nothing'}"). Re-record the arrow graph with TV_NAV_UPDATE=1 and review the new path.`,
    );
  }
  return at;
}
