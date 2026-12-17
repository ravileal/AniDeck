import { TV_USER_AGENT } from './tvMode';

/**
 * webOS relaunch (front E, instrumented in front R).
 *
 * `webos/appinfo.json` sets `handlesRelaunch: true`, which means the platform does **not** cold
 * start the app when the viewer taps the launcher icon again: it hands the event to the document
 * that is already running (`webOSRelaunch`). The document on screen is the tracker's React app, not
 * the shell, and the app had no listener — so the second tap did nothing and the TV stayed on the
 * screen that was behind. This module installs the listener: it brings the app back to `/tv` (the
 * 10-foot shelf) and re-focuses the first actionable element.
 *
 * The field bug showed the limits of reasoning from the bundle alone: the handler ran when the
 * event was dispatched by hand, but the TV did nothing on the real icon tap. Every lifecycle signal
 * that can prove (or disprove) platform delivery is therefore beaconed to `GET /__tvdiag`, which
 * logs one stdout line per event (`[tvdiag] stage=relaunch&event=…`). The beacon is fire-and-forget:
 * it never blocks or breaks the navigation.
 *
 * The same field run proved `webOSRelaunch` *does* arrive, and that calling the platform activation
 * APIs (`webOSSystem.activate`/`PalmSystem.activate`) right after it tore the document down —
 * visible → hidden → unload → cold boot. The handler therefore only reasserts DOM focus; it never
 * calls those APIs.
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

export const TVDIAG_PATH = '/__tvdiag';

interface TvRelaunchEnvironment {
  doc?: Document;
  win?: Window | null;
}

/**
 * Relaunch is a platform behavior (webOS), not a layout mode. A desktop browser previewing /tv
 * must keep normal tab-switch behavior; only the real TV platform gets yanked back to /tv on
 * resume/relaunch.
 *
 * Some desktop browsers/extensions may inject "webOS" in the UA; we also require a coarse
 * pointer (no mouse) and no hover capability — real TV remotes match both.
 */
function isTvPlatform(win: Window): boolean {
  if (!TV_USER_AGENT.test(win.navigator.userAgent)) return false;
  try {
    const mq = win.matchMedia('(pointer:fine), (hover:hover)');
    if (mq.matches) return false; // desktop-like input
  } catch {
    // matchMedia not available or threw; fall back to UA only
  }
  return true;
}

/**
 * Fire-and-forget beacon. The response is opaque (`no-cors`), the payload is the query string and
 * the api logs it; a missing `fetch` (jsdom, old engine) or a rejected request is silently ignored.
 */
export function sendTvDiag(win: Window, fields: Record<string, string>): void {
  const fetchFn = win.fetch;
  if (typeof fetchFn !== 'function') return;
  try {
    const query = new URLSearchParams(fields).toString();
    const result = fetchFn.call(win, `${TVDIAG_PATH}?${query}`, {
      mode: 'no-cors',
      cache: 'no-store',
      keepalive: true,
    });
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // A diagnostic beacon must never take the screen down.
  }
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
 *
 * The webOS build already brings the document forward and delivers `webOSRelaunch`; the platform
 * activation calls (`webOSSystem.activate`/`PalmSystem.activate`) that used to live here tore the
 * document down in the field (visible → hidden → unload → cold boot), so only DOM focus remains.
 */
export function returnToTv(win: Window, doc: Document): void {
  try {
    win.focus();
  } catch {
    // Non-fatal: the navigation below still runs.
  }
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
// This function has side effects (adds event listeners); prevent tree-shaking.
/* @__NO_SIDE_EFFECTS__ */ false && installTvRelaunch({});

export function installTvRelaunch({
  doc = document,
  win = doc.defaultView,
}: TvRelaunchEnvironment = {}): () => void {
  if (win === null) return () => undefined;

  const diag = (event: string, extra: Record<string, string> = {}): void => {
    sendTvDiag(win, { stage: 'relaunch', event, path: win.location.pathname, ...extra });
  };

  const onRelaunch = (): void => {
    if (!isTvPlatform(win)) return;
    diag('webOSRelaunch');
    returnToTv(win, doc);
  };
  const onVisibility = (): void => {
    if (!isTvPlatform(win)) return;
    diag('visibilitychange', { state: doc.visibilityState });
    if (doc.visibilityState !== 'visible') return;
    returnToTv(win, doc);
  };
  const onFocus = (): void => {
    if (!isTvPlatform(win)) return;
    diag('focus');
  };
  const onPageShow = (): void => {
    if (!isTvPlatform(win)) return;
    diag('pageshow');
  };
  const onBeforeUnload = (): void => {
    if (!isTvPlatform(win)) return;
    diag('beforeunload');
  };

  if (isTvPlatform(win)) sendTvDiag(win, { stage: 'app', boot: '1', path: win.location.pathname });

  doc.addEventListener('webOSRelaunch', onRelaunch);
  doc.addEventListener('visibilitychange', onVisibility);
  // Some webOS builds dispatch lifecycle events on `window` instead of `document`; the handler is
  // idempotent (the second call only sees the already-updated `/tv` path and re-focuses), so both
  // targets are wired.
  win.addEventListener('webOSRelaunch', onRelaunch);
  win.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('focus', onFocus);
  win.addEventListener('pageshow', onPageShow);
  win.addEventListener('beforeunload', onBeforeUnload);
  return () => {
    doc.removeEventListener('webOSRelaunch', onRelaunch);
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('webOSRelaunch', onRelaunch);
    win.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('focus', onFocus);
    win.removeEventListener('pageshow', onPageShow);
    win.removeEventListener('beforeunload', onBeforeUnload);
  };
}
