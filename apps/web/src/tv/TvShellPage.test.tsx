import { act, cleanup, render } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetTvSplashForTests,
  SPLASH_MAX_MS,
  SPLASH_MIN_MS,
  TV_SIDEBAR_MAX_ITEMS,
  TvSidebar,
  TvSplash,
} from './TvShellPage';

/**
 * T46 §4 and §5 — the opening frame and the section rail.
 *
 * The splash is a one-shot: it appears on the first paint of `/tv`, leaves when the listing answers
 * (or at the one-second ceiling), and never comes back on an internal navigation. The rail is the
 * no-scroller rule stated in CSS and in the component: a fixed-width list, paginated to
 * `TV_SIDEBAR_MAX_ITEMS`, with `overflow-y: hidden` — never `auto`/`scroll`.
 */

const CSS_PATH = ['src/tv/tv.css', 'apps/web/src/tv/tv.css']
  .map((candidate) => resolve(process.cwd(), candidate))
  .find((candidate) => existsSync(candidate));

const css = (): string => (CSS_PATH === undefined ? '' : readFileSync(CSS_PATH, 'utf8'));

const ruleBlock = (selector: string): string => {
  const source = css();
  const start = source.indexOf(`${selector} {`);
  if (start < 0) return '';
  const end = source.indexOf('}', start);
  return end < 0 ? '' : source.slice(start, end);
};

beforeEach(() => {
  resetTvSplashForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TvSplash (T46 §4)', () => {
  it('appears once and leaves when the first listing is ready', () => {
    vi.useFakeTimers();
    const view = render(<TvSplash ready={false} />);
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();

    // The listing answered: the splash may leave, but only after the minimum (no 40 ms flash).
    view.rerender(<TvSplash ready />);
    act(() => {
      vi.advanceTimersByTime(SPLASH_MIN_MS);
    });
    expect(document.querySelector('[data-tv-splash]')).toBeNull();

    // An internal navigation remounts the shell; the splash does not come back in this document.
    view.unmount();
    render(<TvSplash ready={false} />);
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });

  it('never owns the screen for more than a second, even while the listing is slow', () => {
    vi.useFakeTimers();
    render(<TvSplash ready={false} />);
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(SPLASH_MAX_MS - 1);
    });
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });
});

describe('TvSidebar (T46 §5)', () => {
  it('paginates a long section list instead of growing a scroller', () => {
    const items = Array.from({ length: 10 }, (_, index) => ({
      id: `section-${index}`,
      label: `Seção ${index}`,
    }));
    render(<TvSidebar items={items} />);

    expect(document.querySelectorAll('[data-section-id]')).toHaveLength(TV_SIDEBAR_MAX_ITEMS);
    expect(document.querySelector('[data-tv-sidebar-more]')?.textContent).toBe('+4');
  });

  it('declares a vertical overflow that cannot paint a bar', () => {
    const rule = ruleBlock('.tv-sidebar');
    expect(rule).not.toBe('');
    expect(rule).toMatch(/overflow-y:\s*hidden/);
    expect(rule).not.toMatch(/overflow-y:\s*(auto|scroll)/);
    // A fixed rail that cannot grow or shrink with its content.
    expect(rule).toMatch(/flex:\s*0 0 232px/);
  });
});
