import type { Page } from '@playwright/test';

/**
 * What one press of OK did, in the facts a viewer could name: where the screen went, what it asked
 * the api, which control is now marked active, where the focus stands, and what a tile or a row now
 * says about itself.
 *
 * The observation is narrow on purpose, because it is versioned (see `graph.ts` next door): a fact
 * that moved between two runs would make the ratchet noisy and the file unreadable.
 *
 * - `route` — `location.pathname` after the press. When a card opens a screen, the destination *is*
 *   the effect;
 * - `requests` — the writes the press started, plus the one read that is itself an effect: the wall
 *   re-reading its cour when a season tab is pressed. Every other GET is the destination screen
 *   loading, not the press, and is dropped — otherwise opening the player would be measured as "the
 *   player happened", and the graph would grow with the next screen's own reads;
 * - `marks` — the ids carrying `data-active="true"` (a tab, a chip, a rail item): the state a press
 *   on a selector leaves behind;
 * - `focus` — the control holding the browser's focus, read the way `snapshot` reads it (the active
 *   element first, then the painted `data-focused`), because a screen's ring and the browser's focus
 *   are two different things and both are worth seeing;
 * - `painted` — the ids carrying `data-focused="true"`, which is what the ring *shows*;
 * - `armed` / `owned` — the two in-place states a press can leave: a delete corner waiting for its
 *   confirmation, and a season tile that now says «Na biblioteca»;
 * - `subtitle` — the season wall's own label («Outono de 2026 · …»), the paint that has to agree with
 *   the cour the request asked for;
 * - `scroll` — where the rail's scroll target landed, measured against the scroller's own
 *   `scroll-padding-top` (the inset the app declares, not a number chosen here).
 */

export interface ScrollLanding {
  selector: string;
  /** Distance from the target's top to the scroller's top, in CSS pixels. */
  top: number;
  /** The scroller's `scroll-padding-top`, in CSS pixels. */
  padding: number;
  /** `true` when the target sits exactly at that inset, within a pixel of rounding. */
  atPadding: boolean;
}

export interface Outcome {
  route: string;
  requests: string[];
  marks: string[];
  focus: string | null;
  /** The tag of whatever holds the browser's focus — `INPUT` for the rail's field, `BODY` for none. */
  focusTag: string | null;
  /** The id of the failure dialog on screen (`data-dialog-id`), or `null` when none is open. */
  dialog: string | null;
  painted: string[];
  armed: string[];
  owned: string[];
  subtitle: string | null;
  scroll: ScrollLanding | null;
}

/** The api paths whose GET is an effect of a press instead of the next screen's own load. */
const EFFECTFUL_READS = ['/api/v1/metadata/season'];

/**
 * One `METHOD /api/v1/path?query` line per request, the query sorted so two identical presses print
 * the same string.
 */
function canonicalRequest(method: string, url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!parsed.pathname.startsWith('/api/v1/')) return null;
  const isRead = method === 'GET' || method === 'HEAD';
  if (isRead && !EFFECTFUL_READS.includes(parsed.pathname)) return null;
  const query = [...parsed.searchParams.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  return `${method} ${parsed.pathname}${query === '' ? '' : `?${query}`}`;
}

/** Reads the document as it stands, in the vocabulary above. */
export async function readOutcome(
  page: Page,
  requests: string[],
  scrollSelector: string | null,
): Promise<Outcome> {
  const facts = await page.evaluate((selector: string | null) => {
    const idOf = (element: Element | null): string | null => {
      if (element === null) return null;
      const card = element.getAttribute('data-card-id');
      if (card !== null) return card;
      const chip = element.getAttribute('data-chip-id');
      if (chip !== null) return chip;
      const action = element.getAttribute('data-action-id');
      if (action !== null) return `action:${action}`;
      const section = element.getAttribute('data-section-id');
      if (section !== null) return `rail:${section}`;
      if (element.hasAttribute('data-tv-remove-series')) return 'remove-series';
      return null;
    };

    const marks = [...document.querySelectorAll('[data-active="true"]')]
      .map((element) => idOf(element))
      .filter((id): id is string => id !== null)
      .sort();
    const painted = [...document.querySelectorAll('[data-focused="true"]')]
      .map((element) => idOf(element))
      .filter((id): id is string => id !== null)
      .sort();
    const armed = [...document.querySelectorAll('[data-delete-armed="true"]')]
      .map((element) => element.getAttribute('data-delete-id'))
      .filter((id): id is string => id !== null)
      .sort();
    const owned = [...document.querySelectorAll('[data-tv-season-owned]')]
      .map((element) => idOf(element.closest('[data-card-id]')))
      .filter((id): id is string => id !== null)
      .sort();
    const subtitle =
      document.querySelector('[data-tv-season] .tv-season-subtitle')?.textContent ?? null;

    let scroll: {
      selector: string;
      top: number;
      padding: number;
      atPadding: boolean;
    } | null = null;
    if (selector !== null) {
      const target = document.querySelector(selector);
      const scroller = target?.closest('.tv-home') ?? document.querySelector('.tv-home');
      if (target !== null && scroller !== null) {
        const padding = Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0;
        const top = Math.round(
          target.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
        );
        scroll = { selector, top, padding, atPadding: Math.abs(top - padding) <= 2 };
      }
    }

    return {
      route: window.location.pathname,
      marks,
      painted,
      armed,
      owned,
      subtitle,
      scroll,
      focus: idOf(document.activeElement),
      focusTag: document.activeElement?.tagName ?? null,
      dialog: document.querySelector('[data-tv-dialog]')?.getAttribute('data-dialog-id') ?? null,
    };
  }, scrollSelector);

  return { ...facts, requests: [...new Set(requests)].sort() };
}

export interface ObserveOptions {
  /** How long a press may take to show its first effect before the measurement gives up. */
  budgetMs?: number;
  /** A selector the press is expected to scroll to (the rail's section items). */
  scrollTarget?: string | null;
}

/**
 * Presses OK and reports what happened.
 *
 * The wait is a burst, not a sleep: it ends when the press has produced nothing new for
 * `QUIET_MS` (a request answered, the route settled, the paint moved) or the budget runs out. A
 * control that does nothing at all therefore costs the full budget, which is why the number of them
 * is small.
 */
export async function observeActivation(
  page: Page,
  press: () => Promise<void>,
  options: ObserveOptions = {},
): Promise<Outcome> {
  const budgetMs = options.budgetMs ?? 1_500;
  const scrollTarget = options.scrollTarget ?? null;
  const started = page.url();
  const requests: string[] = [];
  const collector = (request: { method: () => string; url: () => string }): void => {
    const line = canonicalRequest(request.method(), request.url());
    if (line !== null) requests.push(line);
  };

  page.on('request', collector);
  try {
    await press();
    let quietSince = Date.now();
    let seen = 0;
    const deadline = Date.now() + budgetMs;
    for (;;) {
      await page.waitForTimeout(50);
      if (requests.length !== seen || page.url() !== started) {
        seen = requests.length;
        quietSince = Date.now();
      }
      if (Date.now() - quietSince >= 350) break;
      if (Date.now() > deadline) break;
    }
  } finally {
    page.off('request', collector);
  }

  return readOutcome(page, requests, scrollTarget);
}

/** Reads the facts of the document without pressing anything (the "before" of a measurement). */
export async function readState(page: Page): Promise<Outcome> {
  return readOutcome(page, [], null);
}
