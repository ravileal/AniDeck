import { act, cleanup, render } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetTvSplashForTests,
  SPLASH_HARD_MS,
  SPLASH_LEAVE_MS,
  SPLASH_MIN_MS,
  SPLASH_SETTLED_MS,
  TvSplash,
} from './TvSplash';

/**
 * The slow-shelf ring.
 *
 * The complaint behind it: on a slow api the splash vanished at its five-second ceiling and left a
 * bare wall — the viewer could not tell "loading" from "broken". The frame now stays up to
 * `SPLASH_HARD_MS` and, once its minimum is spent without an answer, paints a small corner ring in
 * the lockup's own colours. Three properties make it safe on a TV, and each one is measured here:
 *
 * - it is **absent on the fast path** (the listing answering before the minimum never paints it);
 * - it **disappears the instant the listing answers**, not when the fade ends;
 * - it **cannot trap the TV**: the hard ceiling unmounts the frame even with the api silent, and
 *   the page behind it owns the error state from there.
 */

const CSS_PATH = ['src/tv/tv.css', 'apps/web/src/tv/tv.css']
  .map((candidate) => resolve(process.cwd(), candidate))
  .find((candidate) => existsSync(candidate));

const css = (): string => (CSS_PATH === undefined ? '' : readFileSync(CSS_PATH, 'utf8'));

const loader = (): Element | null => document.querySelector('[data-tv-splash-loader]');
const splash = (): Element | null => document.querySelector('[data-tv-splash]');

beforeEach(() => {
  resetTvSplashForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = '';
  resetTvSplashForTests();
});

describe('the splash paints a corner ring while a slow shelf answers (item 4)', () => {
  it('does not paint it before the minimum, then keeps it while the listing is silent', () => {
    vi.useFakeTimers();
    render(<TvSplash ready={false} />);
    expect(splash()).not.toBeNull();

    // ANTES: the frame is inside its minimum (the brand card's own screen), no ring yet.
    act(() => {
      vi.advanceTimersByTime(SPLASH_MIN_MS - 1);
    });
    expect(loader(), 'no ring inside the minimum').toBeNull();
    expect(splash()?.getAttribute('data-state')).toBe('in');

    // DURANTE: the minimum is spent and the listing has not answered — the frame stays, the ring
    // appears. This is the state the old code never had: it unmounted at the five-second ceiling.
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(loader(), 'the ring after the minimum').not.toBeNull();
    expect(splash()?.getAttribute('data-state')).toBe('in');

    // Still there just before the fade of the hard ceiling.
    act(() => {
      vi.advanceTimersByTime(SPLASH_HARD_MS - SPLASH_LEAVE_MS - SPLASH_MIN_MS - 1);
    });
    expect(splash()?.getAttribute('data-state')).toBe('in');
    expect(loader()).not.toBeNull();
  });

  it('drops the ring the instant the listing answers, and unmounts the frame in the same beat', () => {
    vi.useFakeTimers();
    const view = render(<TvSplash ready={false} />);
    act(() => {
      vi.advanceTimersByTime(SPLASH_MIN_MS);
    });
    expect(loader()).not.toBeNull();

    // The shelf answers late: the ring is gone on the next render, before any fade.
    view.rerender(<TvSplash ready />);
    expect(loader(), 'ready kills the ring immediately').toBeNull();
    expect(splash()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(splash(), 'a late answer unmounts the frame at once').toBeNull();
  });

  it('never paints the ring on the fast path', () => {
    vi.useFakeTimers();
    render(<TvSplash ready />);
    for (let elapsed = 0; elapsed < SPLASH_MIN_MS; elapsed += 100) {
      expect(loader(), `no ring at ${String(elapsed)} ms`).toBeNull();
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }
    expect(splash()).toBeNull();
  });

  it('leaves the screen at the hard ceiling even with a silent api, so the TV is never trapped', () => {
    vi.useFakeTimers();
    render(<TvSplash ready={false} />);
    act(() => {
      vi.advanceTimersByTime(SPLASH_HARD_MS - 1);
    });
    expect(splash(), 'still on screen one millisecond before the ceiling').not.toBeNull();
    expect(loader()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    // DEPOIS: gone, ring included; the page behind it shows its own loading/error state.
    expect(splash()).toBeNull();
    expect(loader()).toBeNull();
  });

  it('paints the ring after the settled handoff’s shorter minimum', () => {
    vi.useFakeTimers();
    window.location.hash = '#splash';
    render(<TvSplash ready={false} />);
    expect(splash()?.getAttribute('data-entry')).toBe('settled');

    act(() => {
      vi.advanceTimersByTime(SPLASH_SETTLED_MS - 1);
    });
    expect(loader()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    // The shell already held the three seconds, so the app only waits for the shelf — and says so
    // as soon as its own short minimum is spent.
    expect(loader()).not.toBeNull();
  });
});

describe('the ring stays cheap for a TV gpu (measured in the stylesheet)', () => {
  const rule = (selector: string): string => {
    const start = css().indexOf(`${selector} {`);
    return start < 0 ? '' : css().slice(start, css().indexOf('}', start));
  };

  it('is decoration only: no pointer target, sized for the 10-foot safe area', () => {
    const box = rule('.tv-splash-loader');
    expect(box).toContain('pointer-events: none');
    expect(box).toContain('clamp(72px, 5vw, 96px)');
    expect(box).toMatch(/right:/);
    expect(box).toMatch(/bottom:/);
  });

  it('wears the orange ring with transparent ends and turns by transform alone', () => {
    const ring = rule('.tv-splash-loader-ring');
    expect(ring, 'the ring paints orange').toContain('255 154 61');
    expect(ring, 'the ring keeps transparent ends').toContain('transparent');
    expect(ring).toContain('animation: tv-splash-turn');
    const frames = /@keyframes tv-splash-turn \{[\s\S]*?\n\}/.exec(css())?.[0] ?? '';
    expect(frames).toContain('transform: rotate(1turn)');
    // The two properties a TV composites for free; nothing that repaints a full-screen texture.
    for (const forbidden of ['filter', 'blur(', 'mask', 'box-shadow', 'background-position']) {
      expect(frames, `the turn never animates ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('stops turning under reduced motion, and keeps its colours', () => {
    const reduced = css().slice(css().indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('.tv-splash-loader-ring');
    expect(reduced).toMatch(/\.tv-splash-loader-ring \{\s*animation: none/);
  });
});
