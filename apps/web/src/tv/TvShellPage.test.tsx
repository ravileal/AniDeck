import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StrictMode } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetTvSplashForTests,
  SPLASH_LEAVE_MS,
  SPLASH_HARD_MS,
  SPLASH_MIN_MS,
  SPLASH_SETTLED_MS,
  TvShellPage,
  TvSplash,
} from './TvShellPage';
import { TvShelfPage } from './TvShelfPage';
import { TvDetailShell } from './TvDetailShell';
import { TvPreviewPage } from './TvPreviewPage';
import { TvTopNav } from './components/TvTopNav';
import { TvStageProvider } from './tvStageProvider';
import { claimTvSearchRequest, requestTvSearch } from './tvSearchReturn';
import { TvPageHistoryProvider } from './tvPageHistory';

/**
 * The shell of the TV mode: the opening frame and the **top bar**.
 *
 * The splash is a one-shot: it appears on the first paint of `/`, leaves when the listing answers
 * (or at the one-second ceiling), and never comes back on an internal navigation. The navigation is
 * the bar the operator approved — wordmark on the left, Biblioteca/Lançamentos/Buscar centred,
 * focus as a block of light, the search field in the bar itself — and the side rail is mounted
 * nowhere.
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

const shellCss = (): string => cssOf('src/tv/tv.css');

/** Read one stylesheet from the app, whichever directory the suite was started in. */
const cssOf = (relative: string): string => {
  const path = [relative, `apps/web/${relative}`]
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
  return path === undefined ? '' : readFileSync(path, 'utf8');
};

const navCss = (): string => cssOf('src/tv/tvNav.css');

/** The declarations of one rule block of a stylesheet, its comments stripped. */
const declarations = (source: string, selector: string): Record<string, string> => {
  const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /* The selector may head a list (`.x:focus, .x:focus-visible {`): take its block, not the next. */
  const rule = new RegExp(`(?:^|\\n)${escape(selector)}(?![\\w-])[^{}]*\\{([^}]*)\\}`, 'm').exec(
    source,
  );
  if (rule === null) return {};
  const body = (rule[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  return Object.fromEntries(
    body
      .split(';')
      .map((line) => line.trim())
      .filter((line) => line !== '' && line.includes(':'))
      .map((line) => [
        line.slice(0, line.indexOf(':')).trim(),
        line.slice(line.indexOf(':') + 1).trim(),
      ]),
  );
};

const px = (value: string | undefined, fallback = 0): number => {
  const found = /(-?\d+(?:\.\d+)?)px/.exec(value ?? '');
  return found === null ? fallback : Number(found[1]);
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

  it('never owns the screen for more than the hard ceiling, even while the listing is slow', () => {
    vi.useFakeTimers();
    render(<TvSplash ready={false} />);
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(SPLASH_HARD_MS - 1);
    });
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });

  it('survives a StrictMode double render: the one-shot flag is read, never written, in render', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            text: async () => '[]',
          }) as unknown as Response,
      ),
    );

    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/']}>
          <TvShellPage />
        </MemoryRouter>
      </StrictMode>,
    );

    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
  });
});

/**
 * S40 — the opening frame is a fullscreen brand card, not a blurred still.
 *
 * The measured complaint was "pixelada, cores lavadas e animacao fraca". The pixelation is the
 * asset's (own front), but the *weakness* is the stylesheet's: the entrance animated `filter:
 * blur(6px)` — a per-frame repaint of a 1100 px image, the one thing a TV GPU cannot do at 60 fps —
 * and the splash vanished by unmounting on the same frame the listing answered. The contract here is
 * measurable in the repo because jsdom paints nothing: the fade window is read from `tv.css` and
 * applied to the component's timers, and the keyframes are parsed and inspected for properties that
 * force a repaint.
 */
describe('the opening frame is a fullscreen animated brand card (S40)', () => {
  const repoFile = (candidate: string): string => {
    const found = [candidate, `../../${candidate}`]
      .map((path) => resolve(process.cwd(), path))
      .find((path) => existsSync(path));
    return found === undefined ? '' : readFileSync(found, 'utf8');
  };

  /**
   * One `@keyframes name { … }` block. The inner blocks close on an indented `}`, so the first `}`
   * at column 0 is the end of the outer block — no brace counting needed.
   */
  const keyframes = (name: string): string =>
    new RegExp(`@keyframes ${name} \\{[\\s\\S]*?\\n\\}`).exec(css())?.[0] ?? '';

  /** The declarations of a rule block, comments stripped. */
  const declarations = (selector: string): Record<string, string> => {
    const block = ruleBlock(selector);
    if (block === '') return {};
    const body = block
      .slice(block.indexOf('{') + 1, block.lastIndexOf('}'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    return Object.fromEntries(
      body
        .split(';')
        .map((line) => line.trim())
        .filter((line) => line !== '' && line.includes(':'))
        .map((line) => [
          line.slice(0, line.indexOf(':')).trim(),
          line.slice(line.indexOf(':') + 1).trim(),
        ]),
    );
  };

  /** The first `NNNms` of a value (`opacity 420ms ease-in`). */
  const durationMs = (value: string | undefined): number => {
    const found = /(\d+)ms/.exec(value ?? '');
    return found === null ? 0 : Number(found[1]);
  };

  const splash = (): HTMLElement | null => document.querySelector('[data-tv-splash]');

  it('fades out inside the minimum window, and the fade reads the CSS duration', () => {
    vi.useFakeTimers();
    const leaveMs = durationMs(declarations('.tv-splash').transition);
    // The fade has to exist, has to fit inside the minimum the shell keeps the frame up, and the
    // component's own constant has to be the same number the stylesheet writes.
    expect(leaveMs, '.tv-splash declares its fade-out duration').toBeGreaterThan(0);
    expect(leaveMs).toBeLessThan(SPLASH_MIN_MS / 2);
    expect(leaveMs).toBe(SPLASH_LEAVE_MS);

    render(<TvSplash ready />);

    // ANTES: the frame is on screen, fully opaque, and has not started leaving.
    expect(splash()?.getAttribute('data-state')).toBe('in');

    act(() => {
      vi.advanceTimersByTime(SPLASH_MIN_MS - leaveMs - 1);
    });
    expect(splash()?.getAttribute('data-state')).toBe('in');

    // DURANTE: the last `leaveMs` of the minimum is the fade — still mounted, already leaving.
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(splash()).not.toBeNull();
    expect(splash()?.getAttribute('data-state')).toBe('out');

    // DEPOIS: it unmounts exactly at the minimum, not a millisecond later.
    act(() => {
      vi.advanceTimersByTime(leaveMs);
    });
    expect(splash()).toBeNull();
  });

  it('keeps the hard ceiling while a slow listing holds the frame', () => {
    vi.useFakeTimers();
    const leaveMs = durationMs(declarations('.tv-splash').transition);
    render(<TvSplash ready={false} />);

    act(() => {
      vi.advanceTimersByTime(SPLASH_HARD_MS - leaveMs - 1);
    });
    expect(splash()?.getAttribute('data-state')).toBe('in');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(splash()?.getAttribute('data-state')).toBe('out');
    act(() => {
      vi.advanceTimersByTime(leaveMs);
    });
    expect(splash()).toBeNull();
  });

  it('paints one vector asset in three windows, no text, no alt text, no second source', () => {
    render(<TvSplash ready={false} />);
    const node = splash() as HTMLElement;
    const lockup = node.querySelector('[data-tv-splash-stage]');
    const images = [...node.querySelectorAll('img')];

    expect(lockup).not.toBeNull();
    // One asset, three windows: «Ani», the mark and «eck». It is what lets the words leave while
    // the mark stays, without a second file and without inlining the SVG.
    expect(images).toHaveLength(3);
    for (const image of images) {
      expect(image.getAttribute('src')).toBe('/brand/splash-lockup.svg');
      expect(image.getAttribute('alt')).toBe('');
      expect(image.hasAttribute('srcset')).toBe(false);
    }
    expect(node.querySelectorAll('[data-splash-layer="words"]')).toHaveLength(2);
    expect(node.querySelector('[data-splash-layer="mark"]')).not.toBeNull();
    // Every window carries its own slice of the artwork, and the slices differ. The word windows
    // are fixed frames clipped at the mark's contour (S77): the clip stays on the D's measured
    // edge while the image inside slides, so a letter disappears at the D's edge instead of
    // showing through it or emerging past it — and never at a rectangle's cut short of the stem.
    // The mark's own window stays an inset rectangle: measured on the rendered lockup, its four
    // edges fall on alpha-0 pixels, so the rectangle cannot show (spec 54). The next test pins
    // the contour points themselves.
    const slices = ['ani', 'eck'].map(
      (side) => declarations(`.tv-splash-window[data-splash-side='${side}']`)['clip-path'] ?? '',
    );
    slices.push(declarations(".tv-splash-logo[data-splash-layer='mark']")['clip-path'] ?? '');
    expect(slices[0]?.startsWith('polygon(')).toBe(true);
    expect(slices[1]?.startsWith('polygon(')).toBe(true);
    expect(slices[2]).toBe('inset(32% 41% 32% 41%)');
    expect(new Set(slices).size).toBe(3);
    for (const side of ['ani', 'eck']) {
      const win = node.querySelector(`[data-splash-window][data-splash-side='${side}']`);
      expect(win, `the '${side}' word rides inside a fixed window`).not.toBeNull();
      expect(win?.querySelector(`img[data-splash-side='${side}']`)).not.toBeNull();
    }
    // The deck behind the mark: three cards, painted under the mark's own window.
    expect(node.querySelectorAll('.tv-splash-card')).toHaveLength(3);
    // The screen is the brand: a viewer must never read a word the app itself did not write.
    expect(node.textContent).toBe('');
  });

  it('cuts the word windows at the D contour, not at rectangle edges (S77)', () => {
    // Regression (spec 54): the word windows used to be `clip-path: inset(...)` rectangles — «Ani»
    // cut 33 px (of 1600) before the D's left stem (x 694), leaving a dead black band against the
    // stem, and «eck» cut by a straight vertical at x 915 against the D's curved right side
    // (x 873 at the window's top row, 915 mid-height, 859 at the bottom), so the letters emerged
    // sliced by the rectangle, not by the curve. The boundaries are now dense polygons traced off
    // the rendered lockup's alpha (threshold 128): stem x 694 with its measured bite to 721 at
    // y 471, curve 873→915→859. Pinning the mechanism here is what stops the rectangle coming back.
    const points = (side: string): Array<readonly [number, number]> => {
      const value =
        declarations(`.tv-splash-window[data-splash-side='${side}']`)['clip-path'] ?? '';
      const body = /polygon\(([^)]*)\)/.exec(value)?.[1];
      if (body === undefined) return [];
      return body
        .split(',')
        .map((pair) =>
          pair
            .trim()
            .split(/\s+/)
            .map((token) => Number.parseFloat(token)),
        )
        .filter((pair): pair is [number, number] => pair.length === 2)
        .map(([x, y]) => [x ?? Number.NaN, y ?? Number.NaN] as const);
    };
    const atY = (pts: Array<readonly [number, number]>, y: number): number => {
      const hit = pts.reduce((best, p) => (Math.abs(p[1] - y) < Math.abs(best[1] - y) ? p : best));
      return hit[0];
    };

    for (const side of ['ani', 'eck'] as const) {
      const clip = declarations(`.tv-splash-window[data-splash-side='${side}']`)['clip-path'] ?? '';
      // Negative pin: no rectangle window may return on the word layers.
      expect(clip, `'${side}' window is not a rectangle`).not.toMatch(/^inset\(/);
      expect(clip, `'${side}' window follows the contour`).toMatch(/^polygon\(/);
    }

    const ani = points('ani');
    const eck = points('eck');
    // Positive pin: dense traces (a rectangle in disguise has four points), outer frame untouched.
    expect(ani.length).toBeGreaterThanOrEqual(20);
    expect(eck.length).toBeGreaterThanOrEqual(20);
    expect(Math.min(...ani.map(([x]) => x))).toBeCloseTo(18.4, 1);
    expect(Math.max(...eck.map(([x]) => x))).toBeCloseTo(81.6, 1);

    // «Ani» reaches the measured stem (694/1600 = 43.38 %), not the old rect edge at 41.3 % …
    const aniBoundary = ani.filter(([x]) => x > 20);
    expect(atY(aniBoundary, 47)).toBeCloseTo(43.38, 1);
    expect(atY(aniBoundary, 47)).toBeGreaterThan(42);
    // … and follows the stem's measured bite (x 721 = 45.06 % at y 471/900 = 52.33 %).
    expect(Math.max(...aniBoundary.map(([x]) => x))).toBeGreaterThan(44.5);
    expect(atY(aniBoundary, 52.33)).toBeCloseTo(45.06, 1);

    // «eck» emerges only at the curve: 873 (54.56 %) at the top row, 915 (57.19 %) mid-height,
    // 859 (53.69 %) at the bottom — never the straight 57.2 % cut of the old rectangle.
    const eckBoundary = eck.filter(([x]) => x < 80);
    expect(atY(eckBoundary, 39)).toBeCloseTo(54.56, 1);
    expect(atY(eckBoundary, 50.33)).toBeCloseTo(57.19, 1);
    expect(atY(eckBoundary, 62)).toBeCloseTo(53.69, 1);
    expect(atY(eckBoundary, 39)).toBeLessThan(atY(eckBoundary, 50.33) - 2);
    expect(atY(eckBoundary, 62)).toBeLessThan(atY(eckBoundary, 50.33) - 2);

    // The webOS shell's dead copy of the stage carries the same contour strings, verbatim.
    const strip = (value: string): string => value.replace(/\s+/g, '');
    const shell = strip(repoFile('webos/index.html'));
    for (const side of ['ani', 'eck'] as const) {
      const clip = declarations(`.tv-splash-window[data-splash-side='${side}']`)['clip-path'] ?? '';
      expect(shell, `shell mirrors the '${side}' contour`).toContain(strip(clip));
    }
  });

  it('animates only transform and opacity: no blur, no mask, no layout property', () => {
    const entering = ['tv-splash-zoom', 'tv-splash-words', 'tv-splash-words-eck', 'tv-splash-sheet']
      .map(keyframes)
      .join('\n');

    expect(entering).not.toBe('');
    for (const forbidden of [
      'filter',
      'blur(',
      'mask',
      'background-position',
      'box-shadow',
      'width:',
      'height:',
      'left:',
      'top:',
      'margin:',
    ]) {
      expect(entering, `keyframes must not animate ${forbidden}`).not.toContain(forbidden);
    }
    // Every animated frame still has a transform or an opacity — the two composited properties.
    expect(entering).toContain('transform:');
    expect(entering).toContain('opacity:');

    // And the resting rules do not resurrect the blur the entrance no longer animates.
    expect(declarations('.tv-splash-lockup').filter).toBeUndefined();
    // S41: no breathe — the GIF's push is monotonic, and the extra scale measured +3 px of height
    // the reference never reaches at 1.5–2.1 s. The lockup itself carries no animation now.
    expect(declarations('.tv-splash-lockup').animation).toBeUndefined();
  });

  it('covers the whole viewport, keeps the frame above the wall, and honours reduced motion', () => {
    const rule = declarations('.tv-splash');
    expect(rule.position).toBe('fixed');
    expect(rule.inset).toBe('0');
    expect(rule.overflow).toBe('hidden');
    expect(Number(rule['z-index'])).toBeGreaterThan(0);

    // Reduced motion keeps the brand card, drops the movement: the GIF's first frame, frozen.
    const reduced = css().slice(css().indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).not.toBe('');
    for (const selector of [
      '.tv-splash-stage',
      '.tv-splash-lockup',
      '.tv-splash-logo',
      '.tv-splash-card',
    ]) {
      expect(reduced).toContain(selector);
    }
    expect(reduced).toMatch(/animation:\s*none/);
  });

  it('paints the same dark field as the webOS shell, verbatim', () => {
    const field = declarations('.tv-splash').background;
    expect(field).toBeDefined();
    // S41: the GIF's field is pure black (every pixel outside the lockup measured 0,0,0), so the
    // splash field is #000 — no navy radial halo around the lockup.
    expect(field).toBe('#000');
    // The handoff from the shell to the app is a document change: a different field is a flash.
    const strip = (value: string): string => value.replace(/\s+/g, '');
    expect(strip(repoFile('webos/index.html'))).toContain(strip(field ?? ''));
  });

  it('hands over quickly so the app owns the single full choreography', () => {
    const shell = repoFile('webos/index.html');
    expect(shell).not.toBe('');

    // The webOS shell paints the brand's first frame (f333d3e) and hands over quickly; the app
    // owns the rest of the choreography from that same frame.
    expect(shell).toMatch(/SPLASH_MIN_MS\s*=\s*200/);
    expect(shell).toContain('splash-lockup.svg');
    expect(shell).not.toMatch(/url\s*\+\s*['"]#splash/);
    expect(shell).toContain('return base + route');
  });

  it('pins the GIF beats the choreography was measured against', () => {
    // The camera push: 135.6 px → 150 px of the mark in a 360 px frame is 1.106. The easing is
    // fitted to the reference's height growth per beat (S41): the old curve reached 76 % of the
    // push by 1.5 s where the GIF is at ~49 %, which measured +3 px too tall mid-splash.
    expect(keyframes('tv-splash-zoom')).toContain('scale(1.106)');
    expect(css()).toContain('tv-splash-zoom 2900ms cubic-bezier(0.1, 0, 1, 1)');
    // The wordmark: the reference's own left edge at 0.5 s, 1.0 s, 1.5 s and 1.8 s of the 2.2 s
    // window is 22.7 %, 45.4 %, 68 % and 82 % of it, and those are the steps in the stylesheet.
    for (const stop of ['22.7%', '45.4%', '68%', '82%']) {
      expect(keyframes('tv-splash-words'), `the wordmark step at ${stop}`).toContain(stop);
      expect(keyframes('tv-splash-words-eck'), `the mirrored step at ${stop}`).toContain(stop);
    }
    // The deck opens in the last ~0.8 s: the three cards are staggered 100 ms apart.
    const delays = ['2080ms', '1980ms', '1880ms'];
    for (const delay of delays) {
      expect(css()).toContain(`animation-delay: ${delay}`);
    }
    // The cards are traced wedges, not rotated rectangles: the operator saw the rotation's square
    // corner hanging below the deck's foot as a crooked card. The entry is composited only.
    expect(css()).toContain('tv-splash-sheet 900ms cubic-bezier(0.65, 0.9, 0.25, 1)');
    for (const [card, fill] of [
      [
        '3',
        'linear-gradient(90deg, rgb(0 0 0 / 0%) 72%, rgb(0 0 0 / 50%)), linear-gradient(180deg, #5bdff3, #345a9a 85%, #2f4e8e)',
      ],
      [
        '2',
        'linear-gradient(90deg, rgb(0 0 0 / 0%) 72%, rgb(0 0 0 / 50%)), linear-gradient(180deg, #f3b244, #a96432)',
      ],
      [
        '1',
        'linear-gradient(90deg, rgb(0 0 0 / 0%) 72%, rgb(0 0 0 / 44%)), linear-gradient(180deg, #ee4d78, #7a2f63)',
      ],
    ] as const) {
      const own = declarations(`.tv-splash-card[data-card='${card}']`);
      expect(own['clip-path'], `card ${card} is a traced polygon`).toMatch(/^polygon\(/);
      expect(own['background']?.replace(/\s+/g, ' '), `card ${card} fill`).toBe(fill);
    }
    // The words keep full opacity until they have slid under the mark (measured: the reference's
    // edge letters are still crisp at 2.0 s); the fade only closes the last 5 % of the window.
    expect(keyframes('tv-splash-words')).toMatch(/95% \{\s*opacity: 1/);
    expect(keyframes('tv-splash-words-eck')).toMatch(/95% \{\s*opacity: 1/);
    // And the frame lasts exactly the reference's 3.000 s, so the hold lands on its last frame.
    expect(SPLASH_MIN_MS).toBe(3_000);
  });

  it('leaves as soon as the shelf answers when the shell handed over', () => {
    // The shell already held the frame for its three seconds: the app's floor is the shelf's
    // `ready`, not three more seconds of a still image.
    vi.useFakeTimers();
    window.location.hash = '#splash';
    try {
      const view = render(<TvSplash ready={false} />);
      expect(splash()?.getAttribute('data-entry')).toBe('settled');

      // ANTES: not ready, the frame is up and fully opaque.
      expect(splash()).not.toBeNull();
      expect(splash()?.getAttribute('data-state')).toBe('in');

      // DURANTE: the shelf answers; the frame starts leaving inside the settled window.
      act(() => {
        view.rerender(<TvSplash ready />);
      });
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(splash()).not.toBeNull();
      expect(splash()?.getAttribute('data-state')).toBe('out');

      // DEPOIS: gone after `SPLASH_SETTLED_MS`, which is the 300-500 ms the operator approved.
      act(() => {
        vi.advanceTimersByTime(SPLASH_SETTLED_MS - 1);
      });
      expect(splash()).toBeNull();
      expect(SPLASH_SETTLED_MS).toBeGreaterThanOrEqual(300);
      expect(SPLASH_SETTLED_MS).toBeLessThanOrEqual(500);
    } finally {
      window.location.hash = '';
      cleanup();
      resetTvSplashForTests();
    }
  });

  it('still holds the hard ceiling when a settled handoff never answers', () => {
    vi.useFakeTimers();
    window.location.hash = '#splash';
    try {
      const leaveMs = durationMs(declarations('.tv-splash').transition);
      render(<TvSplash ready={false} />);
      act(() => {
        vi.advanceTimersByTime(SPLASH_HARD_MS - leaveMs - 1);
      });
      expect(splash()?.getAttribute('data-state')).toBe('in');
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(splash()?.getAttribute('data-state')).toBe('out');
      act(() => {
        vi.advanceTimersByTime(leaveMs);
      });
      expect(splash()).toBeNull();
    } finally {
      window.location.hash = '';
      cleanup();
      resetTvSplashForTests();
    }
  });

  it('keeps the first frame under reduced motion, handoff or not', () => {
    const reduced = css().slice(css().indexOf('@media (prefers-reduced-motion: reduce)'));
    // The lockup is visible in both entries: the settled state hides the words only for the
    // animated handoff, and reduced motion overrides it back to the first frame.
    expect(reduced).toMatch(/\.tv-splash-logo \{[^}]*opacity:\s*1/);
  });

  it('opens on the GIF last frame when the shell handed over, with no replay', () => {
    // `#splash` means the shell already played the whole frame: the app writes the end state out
    // and turns every animation off, so the handoff is one still image instead of a second push.
    const rule = new RegExp("\\.tv-splash\\[data-entry='settled'\\] ([^{]+)\\{([^}]*)\\}", 'g');
    const rules = [...css().matchAll(rule)].map((match) => [match[1], match[2]] as const);
    const bodies = (selector: string): string =>
      rules
        .filter(([target]) =>
          (target ?? '')
            .split(',')
            .map((name) => name.trim())
            .some((name) => name === selector || name.endsWith(` ${selector}`)),
        )
        .map(([, body]) => body)
        .join(';');

    expect(bodies('.tv-splash-stage')).toMatch(/transform:\s*scale\(1\.106\)/);
    expect(bodies(".tv-splash-logo[data-splash-layer='words']")).toMatch(/opacity:\s*0/);
    expect(bodies('.tv-splash-card')).toMatch(/opacity:\s*1/);
    // Every layer is switched off: the handoff paints one still frame, not a second push.
    expect(bodies('.tv-splash-stage')).toMatch(/animation:\s*none/);
    expect(bodies('.tv-splash-logo')).toMatch(/animation:\s*none/);
  });

  it('does not replay the entrance when the app was opened by the webOS shell', () => {
    // The shell holds the same frame for three seconds and then hands the browser over. Replaying
    // the entrance would pop the wordmark back to opacity 0 for a fifth of a second — the flash the
    // shared background was supposed to remove.
    window.location.hash = '#splash';
    try {
      render(<TvSplash ready={false} />);
      expect(splash()?.getAttribute('data-entry')).toBe('settled');
    } finally {
      window.location.hash = '';
      cleanup();
      resetTvSplashForTests();
    }

    render(<TvSplash ready={false} />);
    expect(splash()?.getAttribute('data-entry')).toBe('play');
  });
});

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const librarySeries = (id: number): unknown => ({
  id,
  anilistId: 5000 + id,
  malId: null,
  titleRomaji: `Anime ${String(id).padStart(2, '0')}`,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 12,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: `https://img.invalid/cover-${String(id)}.jpg`,
  genres: [],
  description: null,
  studios: [],
  averageScore: null,
  bannerImage: null,
  descriptionPt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
});

/** The one `fetch`: the library, the per-series episode reads, and the search answers. */
const stubApi = (count = 7, searchRows: readonly unknown[] = []): { calls: string[] } => {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('/api/v1/metadata/search'))
        return Promise.resolve(jsonResponse(searchRows));
      if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url)) return Promise.resolve(jsonResponse([]));
      if (url.startsWith('/api/v1/series'))
        return Promise.resolve(
          jsonResponse(Array.from({ length: count }, (_, index) => librarySeries(index + 1))),
        );
      return Promise.resolve(jsonResponse([]));
    }),
  );
  return { calls };
};

const LocationProbe = (): ReactElement => {
  const location = useLocation();
  return <span data-testid="tv-location">{`${location.pathname}${location.search}`}</span>;
};

const renderShell = (columns = 3): void => {
  render(
    <MemoryRouter initialEntries={['/?tv=1']}>
      <TvShellPage>
        <TvShelfPage gridColumns={columns} />
      </TvShellPage>
      <LocationProbe />
    </MemoryRouter>,
  );
};

const bar = (): HTMLElement => document.querySelector('[data-tv-topnav]') as HTMLElement;
const cards = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-tv-card]'));
const cardId = (): string | null | undefined =>
  document.querySelector('[data-tv-card][data-focused="true"]')?.getAttribute('data-card-id');
const field = (): HTMLInputElement => screen.getByRole('searchbox') as HTMLInputElement;
describe('the first frame of /tv (T51 §4)', () => {
  it('paints the splash before any status text, in the committed DOM', async () => {
    stubApi();
    render(
      <MemoryRouter initialEntries={['/']}>
        <TvShellPage />
      </MemoryRouter>,
    );

    const shell = document.querySelector('[data-tv-shell]');
    const splash = document.querySelector('[data-tv-splash]');
    // Since the v5 corrections the wait is the one loading block, not a loose status line.
    const status = document.querySelector('[data-tv-loading]');

    expect(shell).not.toBeNull();
    expect(status?.textContent).toContain('Carregando');
    expect(splash).not.toBeNull();
    // The splash is the first committed node of the shell…
    expect(shell?.firstElementChild).toBe(splash);
    // …and it precedes the status text in document order instead of following it.
    expect(
      (splash as Element).compareDocumentPosition(status as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('does not come back when the shell remounts inside the same document', () => {
    stubApi();
    const view = render(
      <MemoryRouter initialEntries={['/']}>
        <TvShellPage />
      </MemoryRouter>,
    );
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();

    view.unmount();
    render(
      <MemoryRouter initialEntries={['/season']}>
        <TvShellPage>
          <div>outra aba</div>
        </TvShellPage>
      </MemoryRouter>,
    );
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });
});

// --- the bar ---------------------------------------------------------------

describe('the top bar replaces the rail', () => {
  it('paints the responsive brand, the three destinations and nothing of the rail', async () => {
    stubApi();
    renderShell();

    await waitFor(() => expect(cards()).toHaveLength(7));

    expect(bar()).not.toBeNull();
    expect(document.querySelector('[data-tv-sidebar]')).toBeNull();
    expect(document.querySelector('[data-tv-rail-slot]')).toBeNull();

    const labels = Array.from(document.querySelectorAll('.tv-topnav-label')).map(
      (element) => element.textContent,
    );
    expect(labels).toEqual(['Biblioteca', 'Lançamentos', 'Buscar']);
    // Responsive brand: both assets paint; CSS swaps wordmark ↔ D mark at the phone width.
    expect(bar().querySelector('.tv-topnav-brand-wordmark')?.getAttribute('src')).toContain(
      'anideck-wordmark.webp',
    );
    expect(bar().querySelector('.tv-topnav-brand-mark')?.getAttribute('src')).toContain(
      'anideck-mark.webp',
    );
    expect(declarations(navCss(), '.tv-topnav-brand-mark').display).toBe('none');
    expect(navCss()).toMatch(
      /@media \(max-width: 640px\)[\s\S]*?\.tv-topnav-brand-wordmark\s*\{[^}]*display:\s*none/,
    );

    // The bar is the shell's first row; the wall is below it, not beside it.
    const shell = document.querySelector('[data-tv-shell]') as HTMLElement;
    expect(shell.firstElementChild).toBe(document.querySelector('[data-tv-splash]'));
    expect(bar().nextElementSibling?.classList.contains('tv-shell-main')).toBe(true);
  });

  it('says which screen is current with a different signal than the focus', async () => {
    stubApi();
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    const library = screen.getByRole('button', { name: 'Biblioteca' });
    const season = screen.getByRole('button', { name: 'Lançamentos' });
    expect(library.getAttribute('data-current')).toBe('true');
    expect(season.getAttribute('data-current')).toBe('false');

    // The current screen is an accent marker under the word, never the filled block of the ring.
    const current = declarations(navCss(), ".tv-topnav-item[data-current='true']::after");
    expect(px(current.width)).toBeGreaterThan(0);
    expect(current.background).toBe('var(--tv-brand-grad)');
  });

  it('centres the group: equal side columns around the auto column', () => {
    const barRule = declarations(navCss(), '.tv-topnav');
    expect(barRule['grid-template-columns']).toBe('1fr auto 1fr');
    expect(declarations(navCss(), '.tv-topnav-brand')['justify-self']).toBe('start');
    expect(declarations(navCss(), '.tv-topnav-items')['justify-self']).toBe('center');
    expect(declarations(navCss(), '.tv-topnav-tail')['justify-self']).toBe('end');

    /*
     * The arithmetic, at 1920 with the shipped 64px gutter: the two `1fr` columns are equal, so the
     * auto column — the group — is centred on the bar by construction, whatever the wordmark or the
     * group measures. 1920 − 2×64 = 1792 of content.
     */
    const gutter = 64;
    expect(1920 - 2 * gutter).toBe(1792);
    expect(barRule['grid-template-columns']).toBe('1fr auto 1fr');
  });

  it('paints the focus as a block of light, and nothing below the 12px floor', () => {
    const item = declarations(navCss(), '.tv-topnav-item');
    const focus = declarations(navCss(), '.tv-topnav-item:focus-visible');
    expect(px(item.height)).toBe(60);
    expect(px(item['border-radius'])).toBe(999);
    expect(px(item['font-size'])).toBeGreaterThanOrEqual(12);
    expect(focus.background).toBe('var(--text)');
    expect(focus.color).toBe('var(--bg)');
    expect(focus.transform).toBe('scale(1.04)');
    expect(focus['box-shadow'] ?? '').not.toBe('');

    // One height, one place: the bar and the series panel read the same variable.
    expect(navCss()).toContain('--tv-nav-h: 88px');
    expect(declarations(navCss(), '.tv-topnav').height).toBe('var(--tv-nav-h)');
  });

  it('is a row of the shell: the content starts below it', () => {
    const shell = declarations(shellCss(), '.tv-shell');
    expect(shell['flex-direction']).toBe('column');
    // dvh tracks the visible viewport on phone browsers, where 100vh is taller than the
    // visible area and the document becomes scrollable (the bar scrolls away with it);
    // the vh declaration stays first as the fallback for engines without dvh.
    expect(shell.height).toBe('100dvh');
    expect(shellCss()).toMatch(/\.tv-shell \{[^}]*height: 100vh;[^}]*height: 100dvh;/s);
  });

  it('opens /season keeping the query string, and marks «Lançamentos» current', async () => {
    stubApi();
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    fireEvent.click(screen.getByRole('button', { name: 'Lançamentos' }));
    await waitFor(() => expect(screen.getByTestId('tv-location').textContent).toBe('/season?tv=1'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Lançamentos' }).getAttribute('data-current')).toBe(
        'true',
      ),
    );
    expect(screen.getByRole('button', { name: 'Biblioteca' }).getAttribute('data-current')).toBe(
      'false',
    );
  });

  it('«Biblioteca» on /tv moves nothing — the shelf keeps its legitimate position (S54)', async () => {
    stubApi();
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    const intoView = vi.fn();
    (Element.prototype as unknown as { scrollIntoView: typeof intoView }).scrollIntoView = intoView;
    const scroller = document.querySelector<HTMLElement>('section.tv-shelf')!;
    let scrollTopSets = 0;
    let scrollValue = 0;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollValue,
      set: (next: number) => {
        scrollTopSets += 1;
        scrollValue = next;
      },
    });

    try {
      fireEvent.click(screen.getByRole('button', { name: 'Biblioteca' }));

      // Native scrollIntoView scrolls every scrollable ancestor — on a phone browser, where
      // the document is taller than the visible viewport, that includes the document itself:
      // the shell slides up and the menu goes off-screen with the page stuck at the top. And
      // pinning the library section to the top threw the page up past the banner (S54 item 5):
      // on `/` the pick is the screen itself, so the scroller does not move at all.
      expect(intoView).not.toHaveBeenCalled();
      expect(scrollTopSets).toBe(0);
    } finally {
      delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('keeps the fixed settings backdrop behind the bar when focus moves up to the menu', async () => {
    stubApi();
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    // Spec 80: the fixed art is the effective background; no anime card backdrop is mounted.
    const backdrop = screen.getByTestId('tv-settings-backdrop');
    expect(screen.getAllByTestId('tv-settings-backdrop')).toHaveLength(1);
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();
    expect(backdrop.style.backgroundImage).toBe('');

    // ↑ hands the ring to the bar — the fixed backdrop stays and no dynamic layer appears.
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'ArrowUp' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Biblioteca' })),
    );
    expect(screen.getAllByTestId('tv-settings-backdrop')).toHaveLength(1);
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();
    expect(backdrop.style.backgroundImage).toBe('');
  });

  it('keeps the fixed settings backdrop behind the bar while the search field owns the ring', async () => {
    const answer = {
      anilistId: 101,
      malId: null,
      titleRomaji: 'Bleach',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      format: 'TV',
      year: 2004,
      episodesTotal: 366,
      status: 'FINISHED',
      coverImage: 'https://img.invalid/search-cover.jpg',
      bannerImage: null,
      airDates: {},
      relations: [],
      genres: [],
      description: null,
      studios: [],
      averageScore: null,
    };
    stubApi(7, [answer]);
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    const backdrop = screen.getByTestId('tv-settings-backdrop');
    // ANTES: ring on the wall, the fixed settings art is the page background (no dynamic layer).
    expect(screen.getAllByTestId('tv-settings-backdrop')).toHaveLength(1);
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();
    expect(backdrop.style.backgroundImage).toBe('');

    // DURANTE: opening the search hands the ring to the field in the bar — the fixed art stays
    // and no anime art becomes a backdrop layer.
    fireEvent.keyDown(window, { key: 's' });
    await waitFor(() => expect(screen.getByRole('searchbox')).toBeTruthy());
    expect(screen.getAllByTestId('tv-settings-backdrop')).toHaveLength(1);
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();

    // DURANTE (com resultados): the wall is now the answers, still with the fixed backdrop only.
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.getAllByTestId('tv-settings-backdrop')).toHaveLength(1);
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();

    // DEPOIS: ↓ hands the ring back to the wall; focus behavior is untouched and the backdrop is
    // still the fixed art — never the answer card's cover.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(cards()[0]));
    expect(
      document.querySelector('[data-tv-card][data-focused="true"]')?.getAttribute('data-card-id'),
    ).toBeTruthy();
    expect(screen.getAllByTestId('tv-settings-backdrop')).toHaveLength(1);
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();
    expect(backdrop.style.backgroundImage).toBe('');
  });
});

describe('the bar’s remote (←/→ walk, ↓ hands the wall back)', () => {
  it('leaves the wall on ↑ and lands back on the same card on ↓', async () => {
    stubApi();
    renderShell(3);

    await waitFor(() => expect(cards()).toHaveLength(7));
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    // ANTES: the ring is on the wall, the bar is not focused.
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Biblioteca' }));

    // DURANTE: ↑ on the first line hands the ring to the bar; the wall drops its paint, keeping the
    // stop only as the return target (v7 defect 4).
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'ArrowUp' });
    const library = screen.getByRole('button', { name: 'Biblioteca' });
    await waitFor(() => expect(document.activeElement).toBe(library));
    expect(cardId()).toBeUndefined();

    // ←/→ walk the three items and stop at both ends.
    fireEvent.keyDown(library, { key: 'ArrowRight' });
    const season = screen.getByRole('button', { name: 'Lançamentos' });
    expect(document.activeElement).toBe(season);
    fireEvent.keyDown(season, { key: 'ArrowRight' });
    const search = screen.getByRole('button', { name: 'Buscar' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'ArrowLeft' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Lançamentos' }), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(library);

    // DEPOIS: ↓ hands the ring back to the card, which is the same stop it left.
    fireEvent.keyDown(library, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cards()[0]);
    expect(cardId()).toBe('library:series:1');
  });

  it('lands on the preview Voltar pill coming down from the menu, and back up from the pill (S67)', async () => {
    const dto = {
      anilistId: 101573,
      malId: null,
      titleRomaji: 'Bleach',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      format: 'TV',
      year: 2004,
      episodesTotal: 366,
      status: 'FINISHED',
      coverImage: 'https://img.invalid/bleach.jpg',
      bannerImage: null,
      airDates: {},
      relations: [],
      genres: [],
      description: null,
      studios: [],
      averageScore: null,
      trackedSeriesId: null,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/metadata/search')) return Promise.resolve(jsonResponse([dto]));
        if (url.startsWith('/api/v1/metadata/anilist/')) return Promise.resolve(jsonResponse(dto));
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        if (url.startsWith('/api/v1/series'))
          return Promise.resolve(
            jsonResponse(Array.from({ length: 7 }, (_, index) => librarySeries(index + 1))),
          );
        return Promise.resolve(jsonResponse([]));
      }),
    );
    render(
      <MemoryRouter initialEntries={['/?tv=1']}>
        <TvPageHistoryProvider>
          <Routes>
            <Route path="/" element={<TvShellPage />} />
            <Route
              path="/anilist/:anilistId"
              element={
                <TvDetailShell>
                  <TvPreviewPage />
                </TvDetailShell>
              }
            />
            <Route path="/series/:id" element={<LocationProbe />} />
          </Routes>
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(cards()).toHaveLength(7));
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(1));
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cards()[0]);
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'Enter' });
    await screen.findByRole('heading', { name: 'Bleach' });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-action-id')).toBe('none'),
    );

    // ↑ da primeira ação sobe à pill; ↑ da pill entrega o anel ao menu.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Biblioteca' })),
    );

    // ↓ do menu pousa na pill Voltar — não na primeira ação.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-tv-preview-voltar')).toBe(true),
    );
  });
});

describe('the search lives in the bar and answers on the wall', () => {
  const anime = {
    anilistId: 101573,
    malId: 37786,
    titleRomaji: 'Yagate Kimi ni Naru',
    titleEnglish: 'Bloom Into You',
    titleNative: null,
    synonyms: [],
    format: 'TV',
    year: 2018,
    episodesTotal: 13,
    status: 'FINISHED',
    coverImage: 'https://img.invalid/search-cover.jpg',
    bannerImage: null,
    airDates: {},
    relations: [],
    genres: [],
    description: null,
    studios: [],
    averageScore: null,
  };

  /** Three answers, all sharing `ble`, so the wall's order is stable and never accidental. */
  const threeAnimes = [
    { ...anime, anilistId: 101, titleRomaji: 'Bleach' },
    { ...anime, anilistId: 202, titleRomaji: 'Bleach: Sennen Kessen-hen' },
    { ...anime, anilistId: 303, titleRomaji: 'Bleach the Movie' },
  ];

  const search = async (term: string, expected = 3): Promise<void> => {
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: term } });
    await waitFor(() => expect(cards()).toHaveLength(expected));
  };

  /*
   * Run anime-tracker-ui-v6, defect 11: a query with no answer used to be a note and a wall with no
   * stop — the caret stayed in the field and the remote had nowhere to go. The empty state is now a
   * row of two real actions, one key below the field, and OK opens the route of the focused one.
   */
  it('↓ leaves a query with no answer for the empty state’s row, and OK opens its route', async () => {
    stubApi(7, []); // the search answers nothing
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'zzz' } });
    await waitFor(() => expect(screen.getByText('Nenhum resultado para «zzz».')).toBeTruthy());

    const actions = (): HTMLElement[] =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-tv-empty-action]'));

    // ANTES: the caret is in the field, the wall has no card, the state offers two ways out.
    expect(document.activeElement).toBe(field());
    expect(cards()).toHaveLength(0);
    expect(actions()).toHaveLength(2);

    // DURANTE: ↓ is the way out of the caret, onto the first action.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(actions()[0]);
    expect(document.activeElement).not.toBe(field());

    // → walks to «Biblioteca», ← comes back — a row, never a single trap.
    fireEvent.keyDown(actions()[0] as HTMLElement, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(actions()[1]);
    fireEvent.keyDown(actions()[1] as HTMLElement, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(actions()[0]);

    // DEPOIS: OK under the focus opens that action's route, not the one it left.
    fireEvent.keyDown(actions()[0] as HTMLElement, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('tv-location').textContent).toBe('/season?tv=1'));
  });

  it('opens on `s`, paints the field inside the bar, and gives the query to the wall', async () => {
    stubApi(1, threeAnimes);
    renderShell();

    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.queryByRole('searchbox')).toBeNull();

    fireEvent.keyDown(window, { key: 's' });
    expect(document.activeElement).toBe(field());
    expect(bar().contains(field())).toBe(true);

    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy();
    expect(cards().map((card) => card.getAttribute('data-card-id'))).toEqual([
      'search:101',
      'search:202',
      'search:303',
    ]);
  });

  /*
   * Run anime-tracker-ui-v3: a busca pedida numa rota sem parede (série, lançamentos, preview) chega
   * aqui como um pedido pendente. A barra que monta em /tv abre o campo uma vez, com o caret dentro.
   */
  it('abre o campo por um pedido vindo de outra rota, uma vez só', async () => {
    stubApi(1, threeAnimes);
    claimTvSearchRequest(); // zera um pedido de um teste anterior
    requestTvSearch();
    renderShell();

    await waitFor(() => expect(screen.getByRole('searchbox')).toBeTruthy());
    expect(document.activeElement).toBe(field());
    expect(bar().contains(field())).toBe(true);

    // O pedido foi respondido: fechar o campo o mantém fechado (nada reabre sozinho depois).
    fireEvent.keyDown(field(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
  });

  it('asks AniList only after the debounce', async () => {
    const { calls } = stubApi(1, threeAnimes);
    renderShell();
    fireEvent.keyDown(window, { key: 's' });

    fireEvent.change(field(), { target: { value: 'ble' } });
    expect(calls.filter((url) => url.startsWith('/api/v1/metadata/search'))).toHaveLength(0);

    const searches = (): string[] =>
      calls.filter((url) => url.startsWith('/api/v1/metadata/search'));
    await waitFor(() => expect(searches()).toHaveLength(1));
    expect(searches()[0]).toBe('/api/v1/metadata/search?q=ble');
  });

  it('hands the ring from the field to the answers on ↓, and Enter opens the preview', async () => {
    stubApi(1, threeAnimes);
    renderShell();
    await search('ble');

    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cards()[0]);

    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'Enter' });
    expect(screen.getByTestId('tv-location').textContent).toBe('/anilist/101?tv=1');
  });

  /*
   * Run anime-tracker-ui-v6, defect 9: «Buscar» from any route is a trip to the wall that paints the
   * answers. Voltar closes the search and gives the route the viewer was browsing back — never
   * strands them on `/`.
   */
  it('Voltar closes a search opened from another route and gives that route back', async () => {
    stubApi(7);
    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <TvShellPage>
          <div data-testid="wall-stub">temporada</div>
        </TvShellPage>
        <LocationProbe />
      </MemoryRouter>,
    );
    const at = (): string => screen.getByTestId('tv-location').textContent ?? '';

    // ANTES: the viewer is browsing the season.
    expect(at()).toBe('/season?tv=1');

    // DURANTE: `s` asks for the field; the answers live on the wall, so the route becomes `/`.
    fireEvent.keyDown(window, { key: 's' });
    await waitFor(() => expect(at()).toBe('/?tv=1'));
    await waitFor(() => expect(screen.getByRole('searchbox')).toBeTruthy());
    expect(document.activeElement).toBe(field());

    // DEPOIS: Voltar on the empty field closes the search and gives the season back.
    fireEvent.keyDown(field(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    await waitFor(() => expect(at()).toBe('/season?tv=1'));
    // NEGATIVO: the viewer was not left on the wall.
    expect(at()).not.toBe('/?tv=1');
  });

  it('Escape limpa a busca e devolve o caret ao campo; o Escape seguinte volta à parede', async () => {
    stubApi(1, threeAnimes);
    renderShell();
    await search('ble');

    // O viewer está na parede: ↓ entrega o anel às respostas, e o Escape nasce num cartão.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cards()[0]);

    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'Escape' });
    expect(field().value).toBe('');
    // Limpar a busca devolve o caret ao campo que a possui; a parede não rouba o foco — e, com o
    // campo aberto e vazio, a parede é a temporada (correção 8 do operador), nunca a biblioteca.
    expect(document.activeElement).toBe(field());
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Em exibição nesta temporada' })).toBeTruthy(),
    );
    expect(screen.queryByRole('region', { name: 'Biblioteca' })).toBeNull();

    fireEvent.keyDown(field(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    // Fechar o campo é voltar à parede, no cartão que ela pinta como focado.
    const painted = document.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');
    expect(painted).not.toBeNull();
    expect(document.activeElement).toBe(painted);
    expect(bar().contains(document.activeElement)).toBe(false);
  });

  it('says when nothing was found, on the wall and not in the bar', async () => {
    stubApi(1, []);
    renderShell();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'zzzz' } });

    await waitFor(() =>
      expect(document.querySelector('.tv-shell-main')?.textContent).toContain(
        'Nenhum resultado para «zzzz»',
      ),
    );
    expect(cards()).toHaveLength(0);
    expect(bar().textContent).not.toContain('Nenhum resultado');
  });
});

// ---------------------------------------------------------------------------
// a busca pedida na barra de uma rota sem parede (run anime-tracker-ui-v3)
// ---------------------------------------------------------------------------

/**
 * Os dois defeitos que a revisão read-only da frente A mediu no navegador (manager id 116).
 *
 * `/` e `/season` montam o MESMO shell e a MESMA barra: trocar de rota não remonta nada. O
 * pedido de busca era respondido num efeito de montagem, então «Buscar» na temporada levava a `/`
 * com o campo fechado — e o pedido ficava pendente, abrindo o campo sozinho na série (rota sem
 * parede para pintar respostas). O primeiro teste é o fluxo real; o segundo prova que a série não
 * herda pedido nenhum.
 */
describe('a busca pedida na barra (run anime-tracker-ui-v3)', () => {
  const threeAnimes = [
    {
      anilistId: 101,
      malId: null,
      titleRomaji: 'Bleach',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      format: 'TV',
      year: 2004,
      episodesTotal: 366,
      status: 'FINISHED',
      coverImage: 'https://img.invalid/bleach.jpg',
      bannerImage: null,
      airDates: {},
      relations: [],
    },
    {
      anilistId: 202,
      malId: null,
      titleRomaji: 'Bleach: Sennen Kessen-hen',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      format: 'TV',
      year: 2022,
      episodesTotal: 13,
      status: 'FINISHED',
      coverImage: 'https://img.invalid/bleach-tybw.jpg',
      bannerImage: null,
      airDates: {},
      relations: [],
    },
  ];

  it('abre o campo ao escolher Buscar em /season, sem o shell remontar', async () => {
    stubApi(1, threeAnimes);
    render(
      <MemoryRouter initialEntries={['/season']}>
        <Routes>
          <Route path="/" element={<TvShellPage />} />
          <Route
            path="/season"
            element={
              <TvShellPage>
                <p>temporada</p>
              </TvShellPage>
            }
          />
        </Routes>
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));

    await waitFor(() => expect(screen.getByTestId('tv-location').textContent).toBe('/'));
    await waitFor(() => expect(screen.getByRole('searchbox')).toBeTruthy());
    expect(bar().contains(field())).toBe(true);
    expect(document.activeElement).toBe(field());
  });

  it('uma série aberta não herda pedido pendente nem abre o campo', () => {
    claimTvSearchRequest(); // zera um pedido de um teste anterior
    requestTvSearch();
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <TvStageProvider>
          <TvTopNav onPick={() => undefined} />
        </TvStageProvider>
      </MemoryRouter>,
    );

    // ANTES: a barra de montagem única respondia o pedido e abria um campo sem parede.
    expect(screen.queryByRole('searchbox')).toBeNull();
    // E o pedido morreu ali: a próxima parede não abre uma busca que ninguém pediu.
    expect(claimTvSearchRequest()).toBe(false);
  });
});

/**
 * Operator's corrections 8, 9 and 10 (run anime-tracker-ui-v5): the field opens on the cour instead
 * of an empty wall, carries an arrow back to the menu on its left, and every wait is the one
 * `TvLoading` block instead of a loose «Carregando…».
 */
describe('the open field: the cour first, the arrow back, one loading', () => {
  const courAnime = (id: number, title: string): unknown => ({
    anilistId: id,
    malId: null,
    titleRomaji: title,
    titleEnglish: null,
    titleNative: null,
    synonyms: [],
    format: 'TV',
    year: 2026,
    episodesTotal: 12,
    status: 'RELEASING',
    coverImage: `https://img.invalid/cour-${String(id)}.jpg`,
    bannerImage: null,
    airDates: {},
    relations: [],
    genres: [],
    description: null,
    studios: [],
    averageScore: null,
  });

  const COUR = [courAnime(901, 'Frieren'), courAnime(902, 'Dandadan'), courAnime(903, 'Orb')];

  /** The library read answers empty, so every card on screen belongs to the browse. */
  const stubCourApi = (cour: readonly unknown[] = COUR): { calls: string[] } => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith('/api/v1/metadata/season')) return Promise.resolve(jsonResponse(cour));
        if (url.startsWith('/api/v1/metadata/search')) return Promise.resolve(jsonResponse([]));
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        if (url.startsWith('/api/v1/series')) return Promise.resolve(jsonResponse([]));
        return Promise.resolve(jsonResponse([]));
      }),
    );
    return { calls };
  };

  it('opens on the cour as cards of the wall, and gives the wall back when the term clears', async () => {
    const { calls } = stubCourApi();
    renderShell();

    // ANTES: the field is closed and the wall has nothing (empty library, no browse request).
    await waitFor(() => expect(screen.getByText(/Nada por aqui ainda/)).toBeTruthy());
    expect(cards()).toHaveLength(0);
    expect(calls.some((url) => url.startsWith('/api/v1/metadata/season'))).toBe(false);

    // DURANTE: the field opens with no term — the cour paints, as the wall's own cards.
    fireEvent.keyDown(window, { key: 's' });
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(screen.getByRole('heading', { name: 'Em exibição nesta temporada' })).toBeTruthy();
    expect(cards().map((card) => card.getAttribute('data-card-id'))).toEqual([
      'search:901',
      'search:902',
      'search:903',
    ]);
    expect(calls.some((url) => url.startsWith('/api/v1/metadata/season'))).toBe(true);
    // The shelf's own empty line is about a wall that is not painted: the browse owns the screen.
    expect(screen.queryByText(/Nada por aqui ainda/)).toBeNull();

    // A term takes the wall over; with no answer the note says so and no card is painted.
    fireEvent.change(field(), { target: { value: 'zz' } });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Resultados para “zz”' })).toBeTruthy(),
    );
    expect(cards()).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: 'Em exibição nesta temporada' })).toBeNull();

    // DEPOIS: clearing the term gives the cour back — the empty wall was the regression.
    fireEvent.keyDown(field(), { key: 'Escape' });
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(screen.getByRole('heading', { name: 'Em exibição nesta temporada' })).toBeTruthy();
  });

  it('paints the one loading block while the cour is being read — not a loose line', async () => {
    // The cour read never answers: the open field owns a TvLoading until it does.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/metadata/season')) {
          return new Promise<Response>(() => undefined);
        }
        return Promise.resolve(jsonResponse([]));
      }),
    );
    renderShell();
    await waitFor(() => expect(screen.getByText(/Nada por aqui ainda/)).toBeTruthy());

    fireEvent.keyDown(window, { key: 's' });
    await waitFor(() =>
      expect(document.querySelector('#tv-section-search [data-tv-loading]')).not.toBeNull(),
    );
    const loading = document.querySelector('#tv-section-search [data-tv-loading]');
    expect(loading).not.toBeNull();
    expect(loading?.getAttribute('role')).toBe('status');
    expect(loading?.textContent).toContain('Carregando a temporada');
    // Negative: the old loose status line is gone from the browse.
    expect(document.querySelector('#tv-section-search [data-tv-search-status]')).toBeNull();
  });

  it('carries the arrow back on the left of the field: click and Enter return the menu', async () => {
    stubCourApi();
    renderShell();
    await waitFor(() => expect(screen.getByText(/Nada por aqui ainda/)).toBeTruthy());
    fireEvent.keyDown(window, { key: 's' });

    const back = screen.getByRole('button', { name: 'Voltar ao menu' });
    // S63: the arrow stands OUTSIDE the field pill, as its left neighbour in the bar's row.
    expect(back.closest('.tv-rail-search-field')).toBeNull();
    expect(back.compareDocumentPosition(field()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(back);
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    // S54 item 2: voltar lands on the search item, not the route's destination.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Buscar' }));

    // Reopened: ← at the start of the input reaches the arrow, and Enter on it goes back too.
    fireEvent.keyDown(window, { key: 's' });
    const reopened = field();
    expect(document.activeElement).toBe(reopened);
    fireEvent.keyDown(reopened, { key: 'ArrowLeft' });
    const arrow = screen.getByRole('button', { name: 'Voltar ao menu' });
    expect(document.activeElement).toBe(arrow);

    fireEvent.keyDown(arrow, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Buscar' }));
  });

  it('paints the one loading block while the library has not answered — never a loose line', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    renderShell(3);

    const home = document.querySelector('.tv-home') as HTMLElement;
    const loading = home.querySelector('[data-tv-loading]');
    expect(loading).not.toBeNull();
    expect(loading?.getAttribute('role')).toBe('status');
    expect(loading?.textContent).toContain('Carregando');
    expect(home.querySelector('.tv-home-status')).toBeNull();
  });
});

/**
 * S54 (run anideck-topmenu-busca, Frente B): leaving the search, by the operator's rules.
 *
 * Item 2: in the search, ONLY the back arrow («Voltar ao menu») or Backspace on an empty field
 * returns to the menu — and the ring lands on the search item («Buscar»), never on Biblioteca.
 * Item 3: the search is its own screen: picking «Biblioteca» while it owns the wall goes back to
 * the library (today the pick is a no-op: the section anchor is absent from the search wall and
 * the shell, already on `/`, does not navigate — the search is read as the library itself).
 */
describe('S54: só voltar/backspace volta ao menu, e Biblioteca sai da busca', () => {
  const anime = {
    anilistId: 101573,
    malId: null,
    titleRomaji: 'Bleach',
    titleEnglish: null,
    titleNative: null,
    synonyms: [],
    format: 'TV',
    year: 2004,
    episodesTotal: 366,
    status: 'FINISHED',
    coverImage: 'https://img.invalid/bleach.jpg',
    bannerImage: null,
    airDates: {},
    relations: [],
    genres: [],
    description: null,
    studios: [],
    averageScore: null,
  };
  const threeAnimes = [
    { ...anime, anilistId: 101 },
    { ...anime, anilistId: 202, titleRomaji: 'Bleach TYBW' },
    { ...anime, anilistId: 303, titleRomaji: 'Bleach Movie' },
  ];

  const barItem = (name: string): HTMLElement => screen.getByRole('button', { name });

  it('item 2: a seta voltar devolve o foco ao item de busca, não a Biblioteca', async () => {
    stubApi(7, threeAnimes);
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    // ANTES: o campo abriu pela tecla `s` (sem item de origem) e a parede é a de resultados.
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy(),
    );
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('button', { name: 'Buscar' })).toBeNull();

    // DURANTE: só a seta voltar fecha o campo e devolve o menu.
    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao menu' }));

    // DEPOIS: menu de volta, anel no item de busca; a consulta continua (voltar ≠ limpar).
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(document.activeElement).toBe(barItem('Buscar'));
    expect(document.activeElement).not.toBe(barItem('Biblioteca'));
    expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy();
  });

  it('item 2: Backspace com termo não sai; com campo vazio volta ao menu com foco na busca', async () => {
    stubApi(7, threeAnimes);
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));

    // ANTES (negativo): Backspace com termo não sai — o campo é o lugar de digitar.
    fireEvent.keyDown(field(), { key: 'Backspace' });
    expect(screen.getByRole('searchbox')).toBeTruthy();
    expect(document.activeElement).toBe(field());

    // DURANTE: campo limpo (Escape limpa, não fecha) e Backspace sobre o vazio.
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    fireEvent.keyDown(field(), { key: 'Backspace' });

    // DEPOIS: o menu volta com o anel no item de busca.
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(document.activeElement).toBe(barItem('Buscar'));
    expect(document.activeElement).not.toBe(barItem('Biblioteca'));
  });

  it('item 2: ↑ no topo da parede de resultados NÃO volta ao menu — volta ao campo', async () => {
    stubApi(7, threeAnimes);
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cards()[0]);

    // DURANTE: ↑ na primeira linha da busca.
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'ArrowUp' });

    // DEPOIS: o caret volta ao campo; nenhum item do menu aparece nem recebe o anel.
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(screen.queryByRole('button', { name: 'Buscar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Biblioteca' })).toBeNull();
    expect(document.querySelector('[data-tv-card][data-focused="true"]')).toBeNull();
  });

  it('item 2: com o campo fechado e a busca no lugar, ↑ NÃO volta ao menu (só voltar/backspace)', async () => {
    stubApi(7, threeAnimes);
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));

    // O campo fecha pela seta: termo continua, a parede é a da busca, o anel está no menu.
    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao menu' }));
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());

    // ↓ do menu devolve o anel à primeira resposta.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(cards()[0]));

    // DURANTE: ↑ na primeira linha da busca, com o campo já fechado.
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'ArrowUp' });

    // DEPOIS: ninguém foi ao menu — o anel segue na resposta, nenhum item da barra o segura.
    expect(document.activeElement).toBe(cards()[0]);
    expect(document.activeElement).not.toBe(barItem('Biblioteca'));
    expect(cardId()).toBe('search:101');
  });

  it('item 3: clicar em Biblioteca com a busca no lugar volta para a biblioteca', async () => {
    stubApi(7, threeAnimes);
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy(),
    );
    // O estado morto de hoje: a seta fechou o campo, o termo continua e o menu já voltou.
    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao menu' }));
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(document.getElementById('tv-section-library')).toBeNull();

    // DURANTE: Biblioteca na barra.
    fireEvent.click(barItem('Biblioteca'));

    // DEPOIS: a biblioteca é a tela — resultados fora, seção library presente, sem campo.
    await waitFor(() => expect(document.getElementById('tv-section-library')).not.toBeNull());
    expect(screen.queryByRole('heading', { name: 'Resultados para “ble”' })).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(
      cards().filter((card) => card.getAttribute('data-card-id')?.startsWith('library:')),
    ).toHaveLength(7);
  });

  it('item 3: a ação Biblioteca do estado vazio sem resultados também sai da busca', async () => {
    stubApi(7, []); // a busca não responde nada
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));

    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'zzz' } });
    await waitFor(() => expect(screen.getByText('Nenhum resultado para «zzz».')).toBeTruthy());
    const actions = (): HTMLElement[] =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-tv-empty-action]'));
    expect(actions()).toHaveLength(2);

    // DURANTE: ↓ ao par de ações, → até Biblioteca, Enter.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(actions()[0] as HTMLElement, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(actions()[1]);
    fireEvent.keyDown(actions()[1] as HTMLElement, { key: 'Enter' });

    // DEPOIS: a biblioteca voltou; o «nenhum resultado» e a parede da busca saíram.
    await waitFor(() => expect(document.getElementById('tv-section-library')).not.toBeNull());
    expect(screen.queryByText('Nenhum resultado para «zzz».')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Resultados para “zzz”' })).toBeNull();
  });
});

/**
 * S56 (run anideck-busca-voltar, Frente A): o voltar DO CONTROLE REMOTO fecha a busca aberta
 * igual à seta «Voltar ao menu» da UI — com campo cheio ou vazio, o foco aterrissa no item
 * «Buscar» do menu do topo e a consulta continua (voltar ≠ limpar). O back real do webOS não
 * chega como `Escape`: é `keyCode` 461 sem `key` útil (ou nomeado `BrowserBack`/`GoBack`, como
 * o `TvFailureDialog` já trata) — e era esse evento que caía sem handler dentro do campo.
 */
describe('S56: voltar do remoto fecha a busca igual à seta, com foco em Buscar', () => {
  const anime = {
    anilistId: 101573,
    malId: null,
    titleRomaji: 'Bleach',
    titleEnglish: null,
    titleNative: null,
    synonyms: [],
    format: 'TV',
    year: 2004,
    episodesTotal: 366,
    status: 'FINISHED',
    coverImage: 'https://img.invalid/bleach.jpg',
    bannerImage: null,
    airDates: {},
    relations: [],
    genres: [],
    description: null,
    studios: [],
    averageScore: null,
  };
  const threeAnimes = [
    { ...anime, anilistId: 101 },
    { ...anime, anilistId: 202, titleRomaji: 'Bleach TYBW' },
    { ...anime, anilistId: 303, titleRomaji: 'Bleach Movie' },
  ];

  const barItem = (name: string): HTMLElement => screen.getByRole('button', { name });

  /** ANTES: o campo abriu com o caret dentro; com termo, a parede é a de resultados. */
  const openField = async (value?: string): Promise<void> => {
    stubApi(7, threeAnimes);
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));
    fireEvent.keyDown(window, { key: 's' });
    if (value !== undefined) {
      fireEvent.change(field(), { target: { value } });
      await waitFor(() => expect(cards()).toHaveLength(3));
    }
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('button', { name: 'Buscar' })).toBeNull();
  };

  /** DEPOIS: o campo fechou, o menu voltou com o anel em «Buscar» — nunca em «Biblioteca» nem no cartão. */
  const expectClosedToBuscar = async (): Promise<void> => {
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(document.activeElement).toBe(barItem('Buscar'));
    expect(document.activeElement).not.toBe(barItem('Biblioteca'));
    expect(document.activeElement?.hasAttribute('data-tv-card')).toBe(false);
  };

  it('o back do webOS (keyCode 461) fecha a busca COM texto, igual à seta, e preserva a consulta', async () => {
    await openField('ble');

    // DURANTE: o evento real do controle, com o caret no campo cheio.
    fireEvent.keyDown(field(), { key: 'Unidentified', keyCode: 461 });

    // DEPOIS: fechou para o menu em «Buscar»; voltar ≠ limpar (a consulta continua na parede).
    await expectClosedToBuscar();
    expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy();
  });

  it('BrowserBack fecha a busca COM texto, igual à seta', async () => {
    await openField('ble');

    fireEvent.keyDown(field(), { key: 'BrowserBack' });

    await expectClosedToBuscar();
    expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy();
  });

  it.each([
    ['keyCode 461', { key: 'Unidentified', keyCode: 461 }],
    ['GoBack', { key: 'GoBack' }],
  ])('o voltar do remoto (%s) fecha a busca VAZIA com foco em Buscar', async (_label, init) => {
    await openField();

    fireEvent.keyDown(field(), init);

    await expectClosedToBuscar();
  });

  it('guarda: Backspace COM texto não fecha a busca — apagar caractere é digitação', async () => {
    await openField('ble');

    fireEvent.keyDown(field(), { key: 'Backspace' });

    // DEPOIS: o campo segue aberto com o caret dentro, a consulta intacta e nenhum menu à vista.
    expect(screen.getByRole('searchbox')).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe('ble');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('button', { name: 'Buscar' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy();
  });
});

/**
 * S57 (run anideck-busca-voltar, Frente D): on the shelf itself, Voltar with no query to
 * clear unwinds to the page visited before the shelf — «Biblioteca» clicked from
 * «Lançamentos» is a visit, and one back press undoes it. With a query standing, the shelf
 * back verb still clears the query first (above); the stack is only asked when there is
 * nothing of the search left to undo.
 */
describe('S57: voltar na estante sem busca desempilha para a página anterior', () => {
  function IrParaEstante(): ReactElement {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => navigate({ pathname: '/', search: '?tv=1' })}>
        ir à estante
      </button>
    );
  }

  it('temporada → estante → Escape num cartão volta à temporada', async () => {
    stubApi(7);
    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <TvPageHistoryProvider>
          <Routes>
            <Route
              path="/season"
              element={
                <div>
                  temporada <IrParaEstante />
                </div>
              }
            />
            <Route path="/" element={<TvShellPage />} />
          </Routes>
          <LocationProbe />
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    // ANTES: na temporada; DURANTE: chega à estante (Biblioteca) e aperta voltar num cartão.
    fireEvent.click(screen.getByRole('button', { name: 'ir à estante' }));
    await waitFor(() => expect(cards()).toHaveLength(7));
    expect(screen.getByTestId('tv-location').textContent).toBe('/?tv=1');
    expect(screen.queryByText(/temporada/)).toBeNull();
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'Escape' });

    // DEPOIS: a temporada acessada antes da estante; a parede da estante saiu.
    await waitFor(() => expect(screen.getByTestId('tv-location').textContent).toBe('/season?tv=1'));
    expect(screen.getByText(/temporada/)).toBeTruthy();
    expect(cards()).toHaveLength(0);
  });

  /*
   * Relay Frente E (ids 113-115): shelf → busca → resultado (preview) → voltar → voltar
   * undoes in access order without skipping the search restore: the first back pops the
   * preview page and the shelf reopens the standing search (term in the router state, the
   * preview's composed landing); the second back clears that query on the shelf — no page
   * changes underneath it.
   */
  it('busca → preview → voltar restaura a busca; o voltar seguinte limpa a query sem trocar de página', async () => {
    const anime = {
      anilistId: 101,
      malId: null,
      titleRomaji: 'Bleach',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      format: 'TV',
      year: 2004,
      episodesTotal: 366,
      status: 'FINISHED',
      coverImage: 'https://img.invalid/bleach.jpg',
      bannerImage: null,
      airDates: {},
      relations: [],
      genres: [],
      description: null,
      studios: [],
      averageScore: null,
    };
    const searchRows = [
      { ...anime, anilistId: 101 },
      { ...anime, anilistId: 202, titleRomaji: 'Bleach TYBW' },
      { ...anime, anilistId: 303, titleRomaji: 'Bleach Movie' },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/metadata/search'))
          return Promise.resolve(jsonResponse(searchRows));
        if (url.startsWith('/api/v1/metadata/anilist/'))
          return Promise.resolve(
            jsonResponse({
              ...anime,
              trackedSeriesId: null,
            }),
          );
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        if (url.startsWith('/api/v1/series'))
          return Promise.resolve(
            jsonResponse(Array.from({ length: 7 }, (_, index) => librarySeries(index + 1))),
          );
        return Promise.resolve(jsonResponse([]));
      }),
    );
    render(
      <MemoryRouter initialEntries={['/?tv=1']}>
        <TvPageHistoryProvider>
          <Routes>
            <Route path="/" element={<TvShellPage />} />
            <Route path="/anilist/:anilistId" element={<TvPreviewPage />} />
          </Routes>
          <LocationProbe />
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    // ANTES: estante; abre a busca, digita e desce às respostas.
    await waitFor(() => expect(cards()).toHaveLength(7));
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cards()[0]);

    // DURANTE: OK abre o resultado (preview); o voltar do controle sai dele.
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'Enter' });
    await screen.findByRole('heading', { name: 'Bleach' });
    expect(screen.getByTestId('tv-location').textContent).toBe('/anilist/101?tv=1');
    fireEvent.keyDown(window, { key: 'Escape' });

    // DEPOIS (1º voltar): a estante de novo COM a busca restaurada — termo e respostas,
    // campo fechado e menu de volta; nenhuma página pulada.
    await waitFor(() => expect(screen.getByTestId('tv-location').textContent).toBe('/?tv=1'));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy(),
    );
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Buscar' })).toBeTruthy();

    // DEPOIS (2º voltar): Escape no cartão limpa a query na estante — mesma página.
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Resultados para “ble”' })).toBeNull(),
    );
    expect(screen.getByTestId('tv-location').textContent).toBe('/?tv=1');
    expect(document.getElementById('tv-section-library')).not.toBeNull();
  });
});

/** The measureable side of the same corrections: the stylesheet's own numbers and the icon files. */
describe('the v5 corrections, measured in the stylesheets and assets', () => {
  it('gives the wordmark 40px and the field a neutral translucent pill, no gradient (S66)', () => {
    expect(declarations(navCss(), '.tv-topnav').background).toBe('transparent');
    expect(declarations(navCss(), '.tv-topnav')['border-bottom']).toBeUndefined();
    expect(declarations(navCss(), '.tv-topnav-brand-img').height).toBe('40px');
    // S66 supersedes the S63 gradient field: dark translucent fill, neutral 1px border, and
    // the wrapper around the row carries no skin of its own any more.
    const fieldRule = declarations(navCss(), '.tv-topnav-field .tv-rail-search-field');
    expect(fieldRule.background).toBe('rgb(255 255 255 / 12%)');
    expect(fieldRule.border).toBe('1px solid rgb(255 255 255 / 16%)');
    expect(declarations(navCss(), '.tv-topnav-field').background).toBeUndefined();
  });

  it('draws the arrow back as its own glass pill outside the field (S66), focus has no glow shadow', () => {
    // POSITIVO: a seta é uma pill glass separada (fundo translúcido + borda neutra, raio total).
    const back = declarations(navCss(), '.tv-rail-search-back');
    expect(back.background).toBe('rgb(255 255 255 / 12%)');
    expect(back.border).toBe('1px solid rgb(255 255 255 / 16%)');
    expect(px(back['border-radius'])).toBe(999);
    // NEGATIVO: sem banda de anel ::before — a cápsula em si é o botão.
    expect(declarations(navCss(), '.tv-rail-search-back::before')).toEqual({});
    const focus = declarations(navCss(), '.tv-rail-search-back:focus');
    expect(focus['box-shadow']).not.toContain('28px');
    expect(focus['box-shadow']).not.toContain('44px');
  });

  it('points the desktop and manifest icons at the D-forward mark', () => {
    const root = process.cwd();
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'public/brand/site.webmanifest'), 'utf8'),
    ) as { icons: Array<{ src: string; sizes: string }> };
    expect(manifest.icons.map((icon) => icon.src)).toEqual([
      '/brand/app-icon-192.png',
      '/brand/app-icon-512.png',
    ]);
    for (const file of [
      'public/brand/app-icon-192.png',
      'public/brand/app-icon-512.png',
      'public/brand/favicon-32.png',
      'public/brand/apple-touch-icon.png',
    ]) {
      expect(existsSync(resolve(root, file))).toBe(true);
    }
    const html = readFileSync(resolve(root, 'index.html'), 'utf8');
    expect(html).toContain('/brand/favicon-32.png');
    expect(html).toContain('/brand/app-icon-192.png');
  });
});
