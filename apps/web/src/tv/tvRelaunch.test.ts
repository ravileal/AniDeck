import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTvRelaunch } from './tvRelaunch';

/**
 * webOS relaunch contract (front E) and its TV diagnosis beacons (front R).
 *
 * `webos/appinfo.json` declares `handlesRelaunch: true`, so the platform hands the second tap on
 * the launcher icon to the running document as a `webOSRelaunch` event. The app is the remote page
 * served by the tracker, not the shell, so without a listener the tap does nothing. These tests pin
 * the two states (relaunch while away from `/tv`, relaunch already on `/tv`), the desktop negative,
 * the visibility path that must not reload, the cleanup, and the beacons the field diagnosis reads:
 * `stage=app&boot=1` once and one `stage=relaunch&event=…` line per lifecycle signal, with the
 * webOS window activation running before the route changes.
 */

let cleanup: (() => void) | null = null;
let fetchMock: ReturnType<typeof vi.fn>;

function setLocation(path: string): void {
  window.history.replaceState({}, '', path);
}

function appendFocusable(id = 'first-action'): HTMLButtonElement {
  const button = document.createElement('button');
  button.id = id;
  button.textContent = 'Assistir';
  document.body.appendChild(button);
  return button;
}

function relaunch(): void {
  document.dispatchEvent(new Event('webOSRelaunch'));
}

function setTvPlatform(): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36',
    configurable: true,
  });
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Query of the most recent beacon, parsed for assertions. */
function lastDiag(): URLSearchParams {
  const call = fetchMock.mock.calls.at(-1);
  const url = String(call?.[0] ?? '');
  return new URLSearchParams(url.slice(url.indexOf('?') + 1));
}

const originalUserAgent = window.navigator.userAgent;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
  setLocation('/');
  Object.defineProperty(window.navigator, 'userAgent', {
    value: originalUserAgent,
    configurable: true,
  });
  fetchMock = vi.fn(() => Promise.resolve({ status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
  // jsdom implements window.focus as a "not implemented" console error; activation calls it.
  vi.spyOn(window, 'focus').mockImplementation(() => undefined);
  cleanup = installTvRelaunch();
});

afterEach(() => {
  cleanup?.();
  cleanup = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

describe('installTvRelaunch', () => {
  it('sends a TV relaunch from a detail screen back to /tv and re-focuses the first action', () => {
    setTvPlatform();
    setLocation('/series/1?tv=1');
    const button = appendFocusable();

    relaunch();
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/tv');
    expect(window.location.search).toBe('?tv=1');
    expect(document.activeElement).toBe(button);
  });

  it('keeps the current /tv route and does not push a duplicate history entry', () => {
    setTvPlatform();
    setLocation('/tv?tv=1');
    const push = vi.spyOn(window.history, 'pushState');
    const button = appendFocusable();

    relaunch();
    vi.runAllTimers();

    expect(push).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/tv');
    expect(document.activeElement).toBe(button);
  });

  it('ignores the relaunch outside TV mode, without beacons', () => {
    setLocation('/series/1');
    const button = appendFocusable();

    relaunch();
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/series/1');
    expect(document.activeElement).not.toBe(button);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a desktop browser on /tv in place when the tab becomes visible again', () => {
    setLocation('/tv/series/8');
    const push = vi.spyOn(window.history, 'pushState');
    const button = appendFocusable();

    setVisibility('visible');
    vi.runAllTimers();

    // A desktop browser previewing TV layout is not a webOS relaunch: tab switching must not yank
    // the user back to /tv or refocus the shelf.
    expect(push).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/tv/series/8');
    expect(document.activeElement).not.toBe(button);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts the relaunch event dispatched on window instead of document', () => {
    setTvPlatform();
    setLocation('/series/1?tv=1');
    const button = appendFocusable();

    window.dispatchEvent(new Event('webOSRelaunch'));
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/tv');
    expect(document.activeElement).toBe(button);
  });

  it('returns a TV page to /tv when the document becomes visible again, without reloading', () => {
    setTvPlatform();
    setLocation('/series/1?tv=1');
    const push = vi.spyOn(window.history, 'pushState');
    const button = appendFocusable();

    setVisibility('visible');
    vi.runAllTimers();

    expect(push).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/tv');
    expect(document.activeElement).toBe(button);
  });

  it('does not navigate when the document is hidden', () => {
    setTvPlatform();
    setLocation('/series/1?tv=1');

    setVisibility('hidden');
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/series/1');
  });

  it('removes the listeners on cleanup', () => {
    setTvPlatform();
    setLocation('/series/1?tv=1');
    cleanup?.();
    cleanup = null;

    relaunch();
    setVisibility('visible');
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/series/1');
  });
});

describe('lifecycle beacons', () => {
  it('beacons stage=app&boot=1 when the TV app loads on /tv', () => {
    cleanup?.();
    cleanup = null;
    setTvPlatform();
    setLocation('/tv?tv=1');

    cleanup = installTvRelaunch();

    const diag = lastDiag();
    expect(diag.get('stage')).toBe('app');
    expect(diag.get('boot')).toBe('1');
    expect(diag.get('path')).toBe('/tv');
  });

  it('beacons the relaunch with the screen it came from', () => {
    setTvPlatform();
    setLocation('/series/1?tv=1');

    relaunch();
    vi.runAllTimers();

    const diag = lastDiag();
    expect(diag.get('stage')).toBe('relaunch');
    expect(diag.get('event')).toBe('webOSRelaunch');
    expect(diag.get('path')).toBe('/series/1');
  });

  it('focuses the window without calling the webOS activation APIs', () => {
    setTvPlatform();
    setLocation('/series/1?tv=1');
    const activateSystem = vi.fn();
    const activatePalm = vi.fn();
    const push = vi.spyOn(window.history, 'pushState');
    Object.assign(window, {
      webOSSystem: { activate: activateSystem },
      PalmSystem: { activate: activatePalm },
    });

    relaunch();
    vi.runAllTimers();

    // Field evidence: activate() tore the document down (hidden -> unload -> cold boot).
    expect(activateSystem).not.toHaveBeenCalled();
    expect(activatePalm).not.toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(1);

    delete (window as Window & { webOSSystem?: unknown }).webOSSystem;
    delete (window as Window & { PalmSystem?: unknown }).PalmSystem;
  });

  it('beacons visibilitychange with the state, focus, pageshow and beforeunload', () => {
    setTvPlatform();
    setLocation('/tv?tv=1');

    setVisibility('hidden');
    const diag = lastDiag();
    expect(diag.get('event')).toBe('visibilitychange');
    expect(diag.get('state')).toBe('hidden');

    window.dispatchEvent(new Event('focus'));
    expect(lastDiag().get('event')).toBe('focus');

    window.dispatchEvent(new Event('pageshow'));
    expect(lastDiag().get('event')).toBe('pageshow');

    window.dispatchEvent(new Event('beforeunload'));
    expect(lastDiag().get('event')).toBe('beforeunload');
  });
});
