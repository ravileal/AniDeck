import type { Page } from '@playwright/test';
import { settleFocus } from '../harness';
import type { Journey, JourneyStep, Verdict } from './graph';
import { readState } from './observe';
import type { Outcome } from './observe';

/**
 * A journey: the remote pressed in order, with the promise of each step written down before it runs.
 *
 * The arrow and OK contracts judge one press from a fresh document. "Voltar" cannot be judged that
 * way: what back owes the viewer is the *place they left*, and that place only exists inside a
 * history. So a journey is measured in one document, step by step, and each step declares the route
 * and the focus it expects — the two halves of the back invariant. A step whose expectation was
 * wrong is a violation in the versioned file, not a thrown error: the file is where the owner reads
 * what the remote really does.
 */

export interface StepInput {
  /** What was pressed, in the viewer's words: `Enter`, `Escape`, `461`, `↓`, `digitar "tokyo"`. */
  action: string;
  /** The presses themselves. */
  run: (page: Page) => Promise<void>;
  expectRoute: string;
  /**
   * The control that must hold the focus after the step, `field` for the rail's search box, `body`
   * for none at all. A trailing `*` makes it a prefix. `null` means the step does not judge focus.
   */
  expectFocus: string | null;
  /** Anything the step has to add (a result count, the wall's heading). */
  note?: (page: Page) => Promise<string | null>;
}

/** The focus as one word: the control's id, `field`, `body`, or the tag in lower case. */
export function focusLabel(state: Outcome): string | null {
  if (state.focus !== null) return state.focus;
  if (state.focusTag === 'INPUT') return 'field';
  if (state.focusTag === 'BODY') return 'body';
  return state.focusTag === null ? null : state.focusTag.toLowerCase();
}

const focusHonours = (expected: string, actual: string | null): boolean => {
  if (expected.endsWith('*')) return actual !== null && actual.startsWith(expected.slice(0, -1));
  return actual === expected;
};

export async function recordJourney(
  page: Page,
  name: string,
  intent: string,
  steps: readonly StepInput[],
): Promise<Journey> {
  const recorded: JourneyStep[] = [];
  for (const step of steps) {
    await step.run(page);
    /*
     * A step that promised a route gets a bounded wait for it: a client-side navigation happens a
     * task after the key event, and reading the document in between would record the previous
     * screen under the new step's name. A step whose promise is wrong pays the timeout and is then
     * recorded as the violation it is.
     */
    await page
      .waitForFunction((path: string) => window.location.pathname === path, step.expectRoute, {
        timeout: 2_500,
      })
      .catch(() => undefined);
    await settleFocus(page);
    const state = await readState(page);
    const focus = focusLabel(state);
    const routeOk = state.route === step.expectRoute;
    const focusOk = step.expectFocus === null || focusHonours(step.expectFocus, focus);
    const verdict: Verdict = routeOk && focusOk ? 'ok' : 'violation';
    recorded.push({
      action: step.action,
      route: state.route,
      focus,
      painted: state.painted,
      expectRoute: step.expectRoute,
      expectFocus: step.expectFocus,
      verdict,
      note: step.note === undefined ? null : await step.note(page),
    });
  }
  return { name, intent, steps: recorded };
}

/** The remote's back key as webOS sends it: a raw `keyCode`, and no `key` at all. */
export async function pressWebOsBack(page: Page): Promise<void> {
  await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true });
    Object.defineProperty(event, 'keyCode', { get: () => 461 });
    window.dispatchEvent(event);
  });
}

/** `↓ ↑ ← →` in the sentences the graph stores. */
export const ARROW_LABEL: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

export const arrows = (keys: readonly string[]): string =>
  keys.map((key) => ARROW_LABEL[key] ?? key).join(' ');
