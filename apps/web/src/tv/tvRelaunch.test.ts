import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTvRelaunch } from './tvRelaunch';

/**
 * webOS relaunch contract (front E).
 *
 * `webos/appinfo.json` declares `handlesRelaunch: true`, so the platform hands the second tap on
 * the launcher icon to the running document as a `webOSRelaunch` event. The app is the remote page
 * served by the tracker, not the shell, so without a listener the tap does nothing: the TV stays on
 * whatever screen was behind. These tests pin the two states (relaunch while away from `/tv`,
 * relaunch already on `/tv`), the desktop negative (no listener firing outside TV mode), the
 * visibility path that must not reload, and the cleanup.
 */

let cleanup: (() => void) | null = null;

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

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
  setLocation('/');
  cleanup = installTvRelaunch();
});

afterEach(() => {
  cleanup?.();
  cleanup = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = '';
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

describe('installTvRelaunch', () => {
  it('sends a TV relaunch from a detail screen back to /tv and re-focuses the first action', () => {
    setLocation('/series/1?tv=1');
    const button = appendFocusable();

    relaunch();
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/tv');
    expect(window.location.search).toBe('?tv=1');
    expect(document.activeElement).toBe(button);
  });

  it('keeps the current /tv route and does not push a duplicate history entry', () => {
    setLocation('/tv?tv=1');
    const push = vi.spyOn(window.history, 'pushState');
    const button = appendFocusable();

    relaunch();
    vi.runAllTimers();

    expect(push).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/tv');
    expect(document.activeElement).toBe(button);
  });

  it('ignores the relaunch outside TV mode', () => {
    setLocation('/series/1');
    const button = appendFocusable();

    relaunch();
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/series/1');
    expect(document.activeElement).not.toBe(button);
  });

  it('accepts the relaunch event dispatched on window instead of document', () => {
    setLocation('/series/1?tv=1');
    const button = appendFocusable();

    window.dispatchEvent(new Event('webOSRelaunch'));
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/tv');
    expect(document.activeElement).toBe(button);
  });

  it('returns a TV page to /tv when the document becomes visible again, without reloading', () => {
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
    setLocation('/series/1?tv=1');

    setVisibility('hidden');
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/series/1');
  });

  it('removes both listeners on cleanup', () => {
    setLocation('/series/1?tv=1');
    cleanup?.();
    cleanup = null;

    relaunch();
    setVisibility('visible');
    vi.runAllTimers();

    expect(window.location.pathname).toBe('/series/1');
  });
});
