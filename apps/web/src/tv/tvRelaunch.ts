import { detectTvMode } from './tvMode';

/**
 * webOS relaunch (front E).
 *
 * `webos/appinfo.json` sets `handlesRelaunch: true`, which means the platform does **not** cold
 * start the app when the viewer taps the launcher icon again: it hands the event to the document
 * that is already running (`webOSRelaunch`). The document on screen is the tracker's React app, not
 * the shell, and the app had no listener — so the second tap did nothing and the TV stayed on the
 * screen that was behind. This module installs the missing listener: it brings the app back to
 * `/tv` (the 10-foot shelf) and re-focuses the first actionable element, so the remote has a
 * starting point again.
 *
 * `visibilitychange` covers the same transition when the TV engine resumes the page instead of
 * dispatching the relaunch event. It navigates through the SPA history (`pushState` + `popstate`)
 * rather than `location`, so returning to the foreground never reloads the bundle or refetches the
 * library.
 *
 * It is inert outside TV mode (`/tv`, `?tv=1` or the webOS user agent), so a desktop tab that comes
 * back to the foreground keeps whatever screen it was on.
 */

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface TvRelaunchEnvironment {
  doc?: Document;
  win?: Window | null;
}

function isTvClient(win: Window): boolean {
  return detectTvMode({
    pathname: win.location.pathname,
    search: win.location.search,
    userAgent: win.navigator.userAgent,
  });
}

/** Prefer the rail's focused card; otherwise the first focusable element on the screen. */
export function focusFirst(doc: Document = document): void {
  const target =
    doc.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]') ??
    doc.querySelector<HTMLElement>(FOCUSABLE);
  if (target === null) return;
  try {
    target.focus({ preventScroll: true });
  } catch {
    target.focus();
  }
}

/**
 * Put the app back on `/tv` without a reload and re-focus after the route has painted. The focus is
 * deferred one task because the shelf is mounted by React in response to the history event.
 */
export function returnToTv(win: Window, doc: Document): void {
  const { pathname, search } = win.location;
  if (pathname !== '/tv') {
    win.history.pushState({}, '', `/tv${search}`);
    const event =
      typeof globalThis.PopStateEvent === 'function'
        ? new globalThis.PopStateEvent('popstate', { state: {} })
        : new globalThis.Event('popstate');
    win.dispatchEvent(event);
  }
  win.setTimeout(() => focusFirst(doc), 0);
}

/** Wire the listeners; returns the cleanup so tests (and a future hot reload) can detach them. */
export function installTvRelaunch({
  doc = document,
  win = doc.defaultView,
}: TvRelaunchEnvironment = {}): () => void {
  if (win === null) return () => undefined;

  const onRelaunch = (): void => {
    if (!isTvClient(win)) return;
    returnToTv(win, doc);
  };
  const onVisibility = (): void => {
    if (doc.visibilityState !== 'visible' || !isTvClient(win)) return;
    returnToTv(win, doc);
  };

  doc.addEventListener('webOSRelaunch', onRelaunch);
  doc.addEventListener('visibilitychange', onVisibility);
  // Some webOS builds dispatch lifecycle events on `window` instead of `document`; the handler is
  // idempotent (the second call only sees the already-updated `/tv` path and re-focuses), so both
  // targets are wired.
  win.addEventListener('webOSRelaunch', onRelaunch);
  win.addEventListener('visibilitychange', onVisibility);
  return () => {
    doc.removeEventListener('webOSRelaunch', onRelaunch);
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('webOSRelaunch', onRelaunch);
    win.removeEventListener('visibilitychange', onVisibility);
  };
}
