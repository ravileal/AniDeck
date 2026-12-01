import { tvActionFor } from '../useTvFocus';
import type { TvAction } from '../useTvFocus';

/**
 * A key press, as data: what the shelf should do about it, or `null` when it is not the shelf's.
 *
 * The screen used to decide this inline in its `keydown` handler, where the only way to test a
 * guarded press was to render the page and fire an event. As a value it is three checks and a
 * mapping, and the tests can ask it directly: a press in a text field, a press inside the rail and a
 * press on the wall are three different answers.
 */

/** What one press asks the shelf to do. */
export type ShelfPress =
  | { verb: 'activate' }
  /** Escape, or webOS' back key: clears a standing query, otherwise nothing. */
  | { verb: 'back' }
  | { verb: 'vertical'; direction: -1 | 1 }
  | { verb: 'horizontal'; direction: -1 | 1 };

/** The bits of a `KeyboardEvent` the shelf reads, so a test can hand it a plain object. */
export interface KeyLike {
  key: string;
  keyCode?: number;
  target: unknown;
}

/** The three tags that own the keyboard while they hold the focus. */
const FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * The typing targets of the shell: a key that belongs to a field is the field's.
 *
 * Not to be confused with `useTvFocus`'s own guard, which reads the DOM the same way inside the
 * hook — this one is the shelf's copy for presses it sees *before* the ring, and accepts any object
 * so a test can hand it a plain `{ tagName }`.
 */
export function isTypingTarget(target: unknown): boolean {
  if (target === null || typeof target !== 'object') return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  if (element.isContentEditable === true) return true;
  if (typeof element.tagName !== 'string') return false;
  return FIELD_TAGS.has(element.tagName.toUpperCase());
}

/** `true` for a press made inside the rail: its items are buttons and its own listener walks them. */
const insideRail = (target: unknown): boolean =>
  target instanceof Element && target.closest('[data-tv-rail]') !== null;

/** The verb one remote action means to this screen. */
const pressFor = (action: TvAction): ShelfPress => {
  if (action === 'activate') return { verb: 'activate' };
  if (action === 'back') return { verb: 'back' };
  if (action === 'ArrowUp') return { verb: 'vertical', direction: -1 };
  if (action === 'ArrowDown') return { verb: 'vertical', direction: 1 };
  return { verb: 'horizontal', direction: action === 'ArrowLeft' ? -1 : 1 };
};

/**
 * The press the shelf owns, or `null`. Since T51 the field lives in the rail, so this screen reads
 * only the ring's four arrows, OK and Escape — and a press that belongs to a text field, or to the
 * rail's own items, is not the wall's to interpret.
 */
export function shelfPressOf(event: KeyLike): ShelfPress | null {
  const action = tvActionFor(event);
  if (action === null) return null;
  if (isTypingTarget(event.target)) return null;
  if (insideRail(event.target)) return null;
  return pressFor(action);
}
