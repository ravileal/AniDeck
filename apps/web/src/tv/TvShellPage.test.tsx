import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StrictMode } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TV_RAIL_ITEMS,
  resetTvSplashForTests,
  SPLASH_LEAVE_MS,
  SPLASH_MAX_MS,
  SPLASH_MIN_MS,
  SPLASH_SETTLED_MS,
  TV_SIDEBAR_MAX_ITEMS,
  TvShellPage,
  TvSidebar,
  TvSplash,
} from './TvShellPage';
import { TvShelfPage } from './TvShelfPage';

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

  it('never owns the screen for more than five seconds, even while the listing is slow', () => {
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

    // The old initialiser mutated the module flag, so the second (kept) invocation answered
    // "already shown" and the splash never painted. StrictMode runs exactly that path.
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/tv']}>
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

  it('keeps the five-second ceiling while a slow listing holds the frame', () => {
    vi.useFakeTimers();
    const leaveMs = durationMs(declarations('.tv-splash').transition);
    render(<TvSplash ready={false} />);

    act(() => {
      vi.advanceTimersByTime(SPLASH_MAX_MS - leaveMs - 1);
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
    // are fixed frames (S41): the clip stays on the mark's edges while the image inside slides,
    // so a letter disappears at the D's edge instead of showing through it or emerging past it.
    const slices = ['ani', 'eck'].map(
      (side) => declarations(`.tv-splash-window[data-splash-side='${side}']`)['clip-path'] ?? '',
    );
    slices.push(declarations(".tv-splash-logo[data-splash-layer='mark']")['clip-path'] ?? '');
    expect(slices.every((slice) => slice.startsWith('inset('))).toBe(true);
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

  it('animates only transform and opacity: no blur, no mask, no layout property', () => {
    const entering = ['tv-splash-zoom', 'tv-splash-words', 'tv-splash-words-eck', 'tv-splash-fan']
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

    // The shell only paints the dark field; the app plays the full GIF entrance once.
    expect(shell).toMatch(/SPLASH_MIN_MS\s*=\s*200/);
    expect(shell).not.toContain('splash-lockup.svg');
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
    // S41: the cards fan from a pivot inside the mark's lower edge, so only a thin sliver of each
    // card shows left of the D (measured off the GIF's last frame), in the reference's own colours.
    expect(declarations('.tv-splash-card')['transform-origin']).toBe('100% 100%');
    // The fan easing is fitted to the cyan sliver's top-left corner trajectory in the reference
    // (38 % of the turn at +220 ms, 62 % at +320 ms, 84 % at +420 ms — the old curve was at 76 %
    // already at +220 ms and measured 12 px too far left at the 2.1 s beat).
    expect(css()).toContain('tv-splash-fan 900ms cubic-bezier(0.65, 0.9, 0.25, 1)');
    for (const fan of ['--fan: -17deg', '--fan: -13deg', '--fan: -9deg']) {
      expect(css(), `the deck fan ${fan}`).toContain(fan);
    }
    expect(declarations(".tv-splash-card[data-card='3']").background).toBe('#48bbe3');
    expect(declarations(".tv-splash-card[data-card='2']").background).toBe('#eea345');
    expect(declarations(".tv-splash-card[data-card='1']").background).toBe('#d94b77');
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

  it('still holds the five-second ceiling when a settled handoff never answers', () => {
    vi.useFakeTimers();
    window.location.hash = '#splash';
    try {
      const leaveMs = durationMs(declarations('.tv-splash').transition);
      render(<TvSplash ready={false} />);
      act(() => {
        vi.advanceTimersByTime(SPLASH_MAX_MS - leaveMs - 1);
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

describe('the first frame of /tv (T51 §4)', () => {
  const jsonResponse = (body: unknown): Response =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(body),
    }) as unknown as Response;

  const stubShelfApi = (): void => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        if (url.startsWith('/api/v1/series')) return Promise.resolve(jsonResponse([]));
        return Promise.resolve(jsonResponse([]));
      }),
    );
  };

  it('paints the splash before any status text, in the committed DOM', () => {
    stubShelfApi();
    render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvShellPage />
      </MemoryRouter>,
    );

    const shell = document.querySelector('[data-tv-shell]');
    const splash = document.querySelector('[data-tv-splash]');
    const status = document.querySelector('.tv-home-status');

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
    stubShelfApi();
    const view = render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvShellPage />
      </MemoryRouter>,
    );
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();

    // Internal navigation unmounts and remounts the shell; the document already opened.
    view.unmount();
    render(
      <MemoryRouter initialEntries={['/tv/season']}>
        <TvShellPage>
          <div>outra aba</div>
        </TvShellPage>
      </MemoryRouter>,
    );
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });
});

describe('«Lançamentos» in the rail (T51 §3)', () => {
  const RailProbe = (): ReactElement => {
    const location = useLocation();
    return <span data-testid="rail-location">{`${location.pathname}${location.search}`}</span>;
  };

  it('opens /tv/season from the rail item, keeping the query string', () => {
    render(
      <MemoryRouter initialEntries={['/tv?tv=1']}>
        <TvSidebar />
        <RailProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Lançamentos' }));
    expect(screen.getByTestId('rail-location').textContent).toBe('/tv/season?tv=1');
  });

  it('renders the season screen inside the same shell, with the rail still on screen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => '[]',
        } as unknown as Response),
      ),
    );

    const { AppRoutes } = await import('../routes');
    render(
      <MemoryRouter initialEntries={['/tv/season?tv=1']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole('region', { name: 'Lançamentos' })).toBeTruthy());
    expect(document.querySelector('[data-tv-sidebar]')).not.toBeNull();
    expect(document.querySelector('[data-tv-rail-slot]')).not.toBeNull();
    // The rail says which destination is current.
    expect(document.querySelector('[data-section-id="season"]')?.getAttribute('data-active')).toBe(
      'true',
    );
  });
});

describe('the rail is navigation only (T62 §2)', () => {
  const shelfSource = (): string => {
    const path = ['src/tv/TvShelfPage.tsx', 'apps/web/src/tv/TvShelfPage.tsx']
      .map((candidate) => resolve(process.cwd(), candidate))
      .find((candidate) => existsSync(candidate));
    return path === undefined ? '' : readFileSync(path, 'utf8');
  };

  it('paints destinations and nothing else', () => {
    render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvSidebar />
      </MemoryRouter>,
    );

    const labels = Array.from(document.querySelectorAll('.tv-sidebar-label')).map(
      (element) => element.textContent,
    );
    expect(labels).toEqual(['Biblioteca', 'Lançamentos']);

    const rail = document.querySelector('[data-tv-sidebar]') as HTMLElement;
    expect(rail.textContent).not.toContain('Continuar assistindo');
    expect(rail.textContent).not.toContain('Lançando recentemente');
  });

  it('declares no content section as a rail destination', () => {
    const ids = DEFAULT_TV_RAIL_ITEMS.map((item) => item.id);
    expect(ids).toEqual(['library', 'season']);
    for (const item of DEFAULT_TV_RAIL_ITEMS) {
      // The library itself is still a destination; the two content rows are not.
      expect([undefined, 'library']).toContain(item.section);
    }
  });

  it('leaves both content rows to the library screen', () => {
    const source = shelfSource();
    expect(source).toContain("title: 'Continuar assistindo'");
    expect(source).toContain("title: 'Lançando recentemente'");
  });
});

describe('the search of the rail paints its answers on the wall (T66 §2)', () => {
  const jsonResponse = (body: unknown): Response =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(body),
    }) as unknown as Response;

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

  /**
   * Three rows, none of them ranked by accident: the query `ble` is a substring of all three, so the
   * ranking is stable and a test can talk about «the second card» without guessing.
   */
  const threeAnimes = [
    { ...anime, anilistId: 101, titleRomaji: 'Bleach' },
    { ...anime, anilistId: 202, titleRomaji: 'Bleach: Sennen Kessen-hen' },
    { ...anime, anilistId: 303, titleRomaji: 'Bleach the Movie' },
  ];

  const librarySeries = (id: number): unknown => ({
    id,
    anilistId: 5000 + id,
    malId: null,
    titleRomaji: `Anime ${String(id)}`,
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
    coverImage: `https://img.invalid/library-${String(id)}.jpg`,
    genres: [],
    description: null,
    studios: [],
    averageScore: null,
    bannerImage: null,
    descriptionPt: null,
    createdAt: '2026-10-30T03:00:00.000Z',
  });

  /** One `fetch` for the whole shell: search answers, the library, and the per-series episode reads. */
  const stub = (
    rows: readonly unknown[] = [anime],
    library: readonly unknown[] = [],
  ): { calls: string[] } => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith('/api/v1/metadata/search')) return Promise.resolve(jsonResponse(rows));
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        if (url.startsWith('/api/v1/series')) return Promise.resolve(jsonResponse(library));
        return Promise.resolve(jsonResponse([]));
      }),
    );
    return { calls };
  };

  const LocationProbe = (): ReactElement => {
    const location = useLocation();
    return <span data-testid="tv-location">{`${location.pathname}${location.search}`}</span>;
  };

  const renderTv = (columns?: number): void => {
    render(
      <MemoryRouter initialEntries={['/tv?tv=1']}>
        <TvShellPage>
          {columns === undefined ? undefined : <TvShelfPage gridColumns={columns} />}
        </TvShellPage>
        <LocationProbe />
      </MemoryRouter>,
    );
  };

  const rail = (): HTMLElement => document.querySelector('[data-tv-sidebar]') as HTMLElement;
  const main = (): HTMLElement => document.querySelector('.tv-shell-main') as HTMLElement;
  const field = (): HTMLInputElement =>
    screen.getByLabelText('Buscar anime no AniList') as HTMLInputElement;
  /** The tiles of the main area, in paint order: what the viewer is looking at. */
  const wallCards = (): HTMLElement[] =>
    Array.from(main().querySelectorAll<HTMLElement>('[data-tv-card]'));
  /** What the rail paints. Since T66 §2 the answer is always zero cards. */
  const railCards = (): HTMLElement[] =>
    Array.from(rail().querySelectorAll<HTMLElement>('[data-tv-card]'));

  /** The wall card at `index`; a missing one is a broken test, not a silent skip. */
  const cardAt = (index: number): HTMLElement => {
    const card = wallCards()[index];
    if (card === undefined) throw new Error(`no wall card at ${String(index)}`);
    return card;
  };

  const search = async (term: string, expected = 3): Promise<void> => {
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: term } });
    await waitFor(() => expect(wallCards()).toHaveLength(expected));
  };

  it('keeps the field in the rail and nothing else, and gives the query to the wall', async () => {
    stub(threeAnimes, [librarySeries(1)]);
    renderTv();

    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());

    // Collapsed: icons only, no field on the screen.
    expect(screen.queryByLabelText('Buscar anime no AniList')).toBeNull();
    fireEvent.keyDown(window, { key: 's' });
    expect(document.activeElement).toBe(field());
    expect(rail().contains(field())).toBe(true);

    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(wallCards()).toHaveLength(3));

    // The rail is the field and only the field: no strip, no cards, no listbox.
    expect(railCards()).toHaveLength(0);
    expect(document.querySelector('[data-tv-rail-results]')).toBeNull();
    expect(document.querySelector('.tv-rail-results')).toBeNull();
    expect(rail().querySelectorAll('.tv-rail-card')).toHaveLength(0);

    // The answers are the wall's own tiles, under the query's heading.
    expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy();
    expect(wallCards().map((card) => card.getAttribute('data-card-id'))).toEqual([
      'search:101',
      'search:202',
      'search:303',
    ]);
    for (const card of wallCards()) {
      expect(card.classList.contains('tv-tile')).toBe(true);
      expect(card.getAttribute('data-kind')).toBe('result');
      expect(card.querySelector('.tv-tile-thumb img')?.getAttribute('src')).toBe(anime.coverImage);
      expect(card.querySelector('.tv-tile-title')?.textContent).not.toBe('');
    }

    // And the shelf is gone while the query stands: it is the same wall, answered.
    expect(screen.queryByRole('region', { name: 'Biblioteca' })).toBeNull();
  });

  it('asks AniList only after the debounce', async () => {
    const { calls } = stub(threeAnimes);
    renderTv();
    fireEvent.keyDown(window, { key: 's' });

    fireEvent.change(field(), { target: { value: 'ble' } });
    // Nothing reaches AniList on the keystroke itself: the debounce is the whole point.
    expect(calls.filter((url) => url.startsWith('/api/v1/metadata/search'))).toHaveLength(0);

    const searches = (): string[] =>
      calls.filter((url) => url.startsWith('/api/v1/metadata/search'));
    await waitFor(() => expect(searches()).toHaveLength(1));
    expect(searches()[0]).toBe('/api/v1/metadata/search?q=ble');
  });

  it('hands the ring to the answers on ↓, and Enter opens the TV preview of the one it lands on', async () => {
    const { calls } = stub(threeAnimes);
    renderTv();
    await search('ble');

    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(wallCards()[0]);
    // The rail steps back so the wall it answered is readable, and the query stays on screen.
    expect(rail().getAttribute('data-expanded')).toBe('false');
    expect(screen.getByRole('heading', { name: 'Resultados para “ble”' })).toBeTruthy();

    fireEvent.keyDown(cardAt(0), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(wallCards()[1]);
    expect(wallCards()[1]?.getAttribute('data-focused')).toBe('true');

    // The left edge of the answers is the rail too — and it lands on an item, never in the field:
    // a field that took the caret back would swallow the ← the viewer just pressed.
    fireEvent.keyDown(cardAt(1), { key: 'ArrowLeft' });
    const library = screen.getByRole('button', { name: 'Biblioteca' });
    expect(document.activeElement).toBe(library);
    expect(rail().getAttribute('data-expanded')).toBe('true');

    // → from there comes back to the answers, on the line the wall left.
    fireEvent.keyDown(library, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cardAt(1));

    fireEvent.keyDown(cardAt(1), { key: 'Enter' });
    expect(screen.getByTestId('tv-location').textContent).toBe('/tv/anilist/202?tv=1');

    // Enter is a read: one query, one answer, no write of any kind on the way out.
    expect(calls.filter((url) => url.startsWith('/api/v1/metadata/search'))).toHaveLength(1);
  });

  it('clears with Escape on a result: the shelf comes back on the card it left', async () => {
    stub(threeAnimes, [librarySeries(1), librarySeries(2), librarySeries(3), librarySeries(4)]);
    // Two tracks, so «the line the viewer was on» is a real position and not the first card.
    renderTv(2);

    await waitFor(() => expect(wallCards()).toHaveLength(4));
    await waitFor(() => expect(wallCards()[0]?.getAttribute('data-focused')).toBe('true'));

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(wallCards()[2]?.getAttribute('data-focused')).toBe('true');

    await search('ble');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(wallCards()[0]);

    fireEvent.keyDown(cardAt(0), { key: 'Escape' });

    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
    // Same wall, same line: the card the viewer was on before the query.
    expect(wallCards()).toHaveLength(4);
    expect(wallCards()[2]?.getAttribute('data-focused')).toBe('true');
    // And the caret is back in the field, which is where the next query is typed.
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('');
    expect(rail().getAttribute('data-expanded')).toBe('true');
  });

  it('clears with the × button, and Escape on an empty field closes the rail', async () => {
    stub(threeAnimes, [librarySeries(1)]);
    renderTv();
    await search('ble');

    fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());

    // «limpar» is not «fechar»: the rail stays open with the caret in the field. The next Escape,
    // on an already-empty field, is the way out.
    expect(rail().getAttribute('data-expanded')).toBe('true');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(rail().getAttribute('data-expanded')).toBe('false');
    expect(screen.queryByLabelText('Buscar anime no AniList')).toBeNull();
  });

  it('says when nothing was found, under the heading on the wall', async () => {
    stub([]);
    renderTv();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'zzzz' } });

    await waitFor(() => expect(main().textContent).toContain('Nenhum resultado para «zzzz»'));
    expect(wallCards()).toHaveLength(0);
    // The status is the wall's, not the rail's: the sidebar says nothing about results any more.
    expect(rail().textContent).not.toContain('Nenhum resultado');
  });

  it('keeps the rail items one ↓ away when the field is empty', () => {
    stub();
    render(
      <MemoryRouter initialEntries={['/tv?tv=1']}>
        <TvSidebar />
      </MemoryRouter>,
    );

    fireEvent.keyDown(window, { key: 's' });
    expect(document.activeElement).toBe(field());

    // Empty field, no answers: ↓ is the way out of the search and onto the rail's own items.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Biblioteca' }));
  });
});

describe('TvSidebar (T46 §5, T51 §1 and §5)', () => {
  const renderRail = (children: ReactElement): void => {
    render(<MemoryRouter initialEntries={['/tv']}>{children}</MemoryRouter>);
  };

  const rail = (): HTMLElement => document.querySelector('[data-tv-sidebar]') as HTMLElement;
  const expanded = (): string | null => rail().getAttribute('data-expanded');

  it('paginates a long section list instead of growing a scroller', () => {
    const items = Array.from({ length: 10 }, (_, index) => ({
      id: `section-${index}`,
      label: `Seção ${index}`,
    }));
    renderRail(<TvSidebar items={items} />);

    expect(document.querySelectorAll('[data-section-id]')).toHaveLength(TV_SIDEBAR_MAX_ITEMS);
    expect(document.querySelector('[data-tv-sidebar-more]')?.textContent).toBe('+4');
  });

  it('pages to the rest of a long list instead of scrolling to it', () => {
    const items = Array.from({ length: 8 }, (_, index) => ({
      id: `section-${index}`,
      label: `Seção ${index}`,
    }));
    renderRail(<TvSidebar items={items} />);

    const more = document.querySelector('[data-tv-sidebar-more]') as HTMLElement;
    fireEvent.click(more);
    const painted = Array.from(document.querySelectorAll('[data-section-id]')).map((element) =>
      element.getAttribute('data-section-id'),
    );
    expect(painted).toEqual(['section-6', 'section-7']);
  });

  it('is collapsed by default, with an icon and a label on every item', () => {
    renderRail(<TvSidebar />);

    expect(expanded()).toBe('false');
    expect(document.querySelectorAll('.tv-sidebar-icon svg')).toHaveLength(
      DEFAULT_TV_RAIL_ITEMS.length,
    );
    for (const item of DEFAULT_TV_RAIL_ITEMS) {
      const button = screen.getByRole('button', { name: item.label });
      expect(button.getAttribute('title')).toBe(item.label);
      expect(button.querySelector('.tv-sidebar-icon')).not.toBeNull();
      expect(button.querySelector('.tv-sidebar-label')?.textContent).toBe(item.label);
    }
  });

  it('expands and collapses from the keyboard', () => {
    renderRail(<TvSidebar />);

    // The dedicated key: a remote has no pointer to hover with.
    fireEvent.keyDown(window, { key: 's' });
    expect(expanded()).toBe('true');
    expect(rail().querySelector('[data-tv-rail-toggle]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(expanded()).toBe('false');
  });

  it('expands on pointer entry and on focus, and comes back to collapsed when both leave', () => {
    renderRail(<TvSidebar />);

    fireEvent.mouseEnter(rail());
    expect(expanded()).toBe('true');
    fireEvent.mouseLeave(rail());
    expect(expanded()).toBe('false');

    fireEvent.focus(screen.getByRole('button', { name: 'Biblioteca' }));
    expect(expanded()).toBe('true');
    fireEvent.blur(screen.getByRole('button', { name: 'Biblioteca' }), { relatedTarget: null });
    expect(expanded()).toBe('false');
  });

  it('declares a vertical overflow that cannot paint a bar, and two widths that animate', () => {
    const rule = ruleBlock('.tv-sidebar');
    expect(rule).not.toBe('');
    expect(rule).toMatch(/overflow-y:\s*hidden/);
    expect(rule).not.toMatch(/overflow-y:\s*(auto|scroll)/);
    // Collapsed and expanded are the two widths of the same box, and the change is animated.
    expect(rule).toMatch(/width:\s*88px/);
    expect(rule).toMatch(/transition:[^;]*width/);
    expect(ruleBlock(".tv-sidebar[data-expanded='true']")).toMatch(/width:\s*264px/);
    // T69: the slot reserves the rail's current width (88 ↔ 264), on the rail's own clock.
    expect(ruleBlock('.tv-rail-slot')).toMatch(/width:\s*88px/);
    expect(ruleBlock('.tv-rail-slot')).toMatch(/transition:[^;]*width/);
    expect(ruleBlock(".tv-rail-slot[data-expanded='true']")).toMatch(/width:\s*264px/);
  });
});

/**
 * T62 §3 — the glyphs, measured.
 *
 * jsdom has no layout engine: every `getBoundingClientRect()` it answers is 0×0, so a geometry test
 * written against it would pass for *any* stylesheet, including the broken one. What is measured here
 * is the stylesheet's own box model — the declarations are parsed out of `tv.css` and applied to the
 * box tree the component renders. Change a width, a padding, a gap or a border in the CSS and these
 * rects move with it, in the same direction the television would show.
 */
describe('rail icon geometry (T62 §3)', () => {
  /** The declarations of one rule block, as written in `tv.css` (its own comments stripped first). */
  const declaration = (selector: string): Record<string, string> => {
    const block = ruleBlock(selector);
    if (block === '') return {};
    const body = block
      .slice(block.indexOf('{') + 1, block.lastIndexOf('}'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const entries = body
      .split(';')
      .map((line) => line.trim())
      .filter((line) => line !== '' && line.includes(':'))
      .map((line) => [
        line.slice(0, line.indexOf(':')).trim(),
        line.slice(line.indexOf(':') + 1).trim(),
      ]);
    return Object.fromEntries(entries);
  };

  /** The first `px` number of a value (`12px`, `6px 12px`, `3px solid transparent`). */
  const px = (value: string | undefined, fallback = 0): number => {
    const found = /(-?\d+(?:\.\d+)?)px/.exec(value ?? '');
    return found === null ? fallback : Number(found[1]);
  };

  /** An `x y` shorthand (`6px 12px`), collapsed when only one value is written. */
  const pair = (value: string | undefined): { x: number; y: number } => {
    const parts = (value ?? '0').split(/\s+/).filter((part) => part !== '');
    const first = px(parts[0]);
    const second = parts.length > 1 ? px(parts[1]) : first;
    return { x: second, y: first };
  };

  interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  const centre = (box: Box): { x: number; y: number } => ({
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  });

  const inside = (outer: Box, inner: Box): boolean =>
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;

  /** The four states the spec names; `''` is the resting item. */
  const STATES = ['', ':hover', ':focus-visible', "[data-active='true']"] as const;

  /**
   * The measured boxes of one rail item, in one state: the button, the 40×40 icon box and the SVG
   * the icon component renders. `expanded` swaps the rail's width/padding and the item's own row
   * layout for the values the stylesheet writes for them.
   */
  const measure = (
    expanded: boolean,
    state: (typeof STATES)[number] = '',
  ): { button: Box; icon: Box; svg: Box; ring: number } => {
    const railRule = {
      ...declaration('.tv-sidebar'),
      ...(expanded ? declaration(".tv-sidebar[data-expanded='true']") : {}),
    };
    const linkRule = {
      ...declaration('.tv-sidebar-link'),
      ...(expanded ? declaration(".tv-sidebar[data-expanded='true'] .tv-sidebar-link") : {}),
      ...(state === '' ? {} : declaration(`.tv-sidebar-link${state}`)),
    };
    const iconRule = declaration('.tv-sidebar-icon');
    const svgRule = declaration('.tv-sidebar-icon svg');
    const labelRule = declaration('.tv-sidebar-label');

    const railWidth = px(railRule.width);
    const railPadding = pair(railRule.padding);
    const buttonPadding = pair(linkRule.padding);
    const border = px(linkRule.border);
    const gap = px(linkRule.gap);
    const iconWidth = px(iconRule.width);
    const iconHeight = px(iconRule.height);

    const innerWidth = railWidth - 2 * (railPadding.x + border + buttonPadding.x);
    // Collapsed the word is a zero-width slot (`max-width: 0`) so the glyph owns the row; expanded it
    // takes what is left of the row up to its own maximum.
    const labelWidth = expanded
      ? Math.max(0, Math.min(px(labelRule['max-width'], innerWidth), innerWidth - iconWidth - gap))
      : px(labelRule['max-width']);
    const free = Math.max(0, innerWidth - iconWidth - gap - labelWidth);
    const centred = (linkRule['justify-content'] ?? 'normal') === 'center';

    const button: Box = {
      x: railPadding.x,
      y: railPadding.y,
      width: railWidth - 2 * railPadding.x,
      height: iconHeight + 2 * (buttonPadding.y + border),
    };
    const icon: Box = {
      x: button.x + border + buttonPadding.x + (centred ? free / 2 : 0),
      y: button.y + border + buttonPadding.y,
      width: iconWidth,
      height: iconHeight,
    };
    const svgSize = { width: px(svgRule.width), height: px(svgRule.height) };
    const svg: Box = {
      x: icon.x + (icon.width - svgSize.width) / 2,
      y: icon.y + (icon.height - svgSize.height) / 2,
      width: svgSize.width,
      height: svgSize.height,
    };
    const outline = (linkRule.outline ?? '').split(/\s+/);
    const ring = px(outline[0]) + px(linkRule['outline-offset']);

    return { button, icon, svg, ring };
  };

  const renderItems = (): HTMLElement[] => {
    render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvSidebar />
      </MemoryRouter>,
    );
    return Array.from(document.querySelectorAll('[data-section-id]')) as HTMLElement[];
  };

  it('draws a 24×24 SVG in a 40×40 box on every item', () => {
    const items = renderItems();
    expect(items).toHaveLength(DEFAULT_TV_RAIL_ITEMS.length);

    const iconRule = declaration('.tv-sidebar-icon');
    expect(px(iconRule.width)).toBe(40);
    expect(px(iconRule.height)).toBe(40);

    for (const item of items) {
      const glyph = item.querySelector('.tv-sidebar-icon svg') as SVGSVGElement;
      expect(glyph).not.toBeNull();
      expect(glyph.getAttribute('viewBox')).toBe('0 0 24 24');
      // The stylesheet's size is the drawn size: the markup carries no competing width/height.
      expect(px(declaration('.tv-sidebar-icon svg').width)).toBe(24);
      expect(glyph.getAttribute('width')).toBe('24');
      expect(glyph.getAttribute('height')).toBe('24');
    }
  });

  it('centres the glyph on the collapsed item, and keeps it inside it, in all four states', () => {
    renderItems();

    for (const state of STATES) {
      const { button, icon, svg, ring } = measure(false, state);
      const label = `${state === '' ? 'resting' : state}`;

      // The complaint, measured: the glyph sat 8px left of the item's centre line.
      expect(
        Math.abs(centre(icon).x - centre(button).x),
        `${label}: icon centre`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(centre(icon).y - centre(button).y),
        `${label}: icon centre`,
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(centre(svg).x - centre(icon).x), `${label}: svg in box`).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(centre(svg).y - centre(icon).y), `${label}: svg in box`).toBeLessThanOrEqual(
        1,
      );

      // Inside the button in every state — a highlight may never crop the picture it marks.
      expect(inside(button, icon), `${label}: icon box inside the item`).toBe(true);
      expect(inside(icon, svg), `${label}: svg inside its box`).toBe(true);
      expect(inside(button, svg), `${label}: svg inside the item`).toBe(true);

      // The ring is drawn *outside* the box and clear of the glyph, not through it.
      expect(ring, `${label}: ring width`).toBeGreaterThan(0);
      expect(ring, `${label}: ring clear of the icon box`).toBeLessThanOrEqual(icon.x - button.x);
    }
  });

  it('does not let a state move the box: the four states measure the same', () => {
    renderItems();
    const resting = measure(false, '');
    for (const state of STATES) {
      expect(measure(false, state).icon, `${state || 'resting'} icon`).toEqual(resting.icon);
      expect(measure(false, state).button, `${state || 'resting'} button`).toEqual(resting.button);
    }
  });

  it('keeps the glyph vertically centred, and the box inside the item, when the rail is expanded', () => {
    renderItems();

    for (const state of STATES) {
      const { button, icon, svg, ring } = measure(true, state);
      expect(
        Math.abs(centre(icon).y - centre(button).y),
        `${state}: icon centre`,
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(centre(svg).x - centre(icon).x), `${state}: svg in box`).toBeLessThanOrEqual(
        1,
      );
      expect(inside(button, svg), `${state}: svg inside the item`).toBe(true);
      // With a word on the row the glyph starts the row; the label is what shrinks.
      expect(icon.x).toBeGreaterThanOrEqual(button.x);
      expect(ring).toBeLessThanOrEqual(icon.x - button.x);
    }
  });

  /**
   * T66 §2 removed the strip, and the removal is measured here rather than trusted: the rail paints
   * the field and nothing else, so no rule may describe a result card inside it any more.
   */
  it('declares no result strip inside the rail', () => {
    for (const selector of ['.tv-rail-results', '.tv-rail-card', '.tv-rail-search-status']) {
      expect(css(), `${selector} still styled`).not.toContain(selector);
    }
  });

  it('clips the word, never the glyph: no state rule declares box geometry', () => {
    for (const state of STATES) {
      if (state === '') continue;
      const rule = declaration(`.tv-sidebar-link${state}`);
      expect(rule, `${state}: the state needs its own rule`).not.toEqual({});
      for (const property of ['width', 'height', 'padding', 'margin', 'gap', 'transform', 'font']) {
        expect(rule[property], `${state} must not declare ${property}`).toBeUndefined();
      }
      // A border would change the content box (the old ring did exactly that); the ring is an outline.
      expect(rule['border-width']).toBeUndefined();
    }

    const base = declaration('.tv-sidebar-link');
    expect(px(base.border)).toBe(0);
    expect(base.overflow, 'the word clips itself, the button does not clip').not.toBe('hidden');
  });
});

/**
 * T66 §1 — the leftmost column of the wall is the door to the rail.
 *
 * Measured on the television: the focus started on the first card of the library and four `←` in a
 * row left it on that same card, with the rail still `data-expanded="false"`. The wall owns its ring
 * and the rail owns its items, so what is tested here is exactly what the viewer sees: the keys a
 * remote sends and where `document.activeElement` ends up.
 */
describe('← on the leftmost column opens the rail (T66 §1)', () => {
  const jsonResponse = (body: unknown): Response =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(body),
    }) as unknown as Response;

  const series = (id: number): unknown => ({
    id,
    anilistId: 1000 + id,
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

  /** Seven series, no episodes: one «Biblioteca» wall of seven posters in three tracks. */
  const stubWall = (count = 7): void => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        if (url.startsWith('/api/v1/series'))
          return Promise.resolve(
            jsonResponse(Array.from({ length: count }, (_, index) => series(index + 1))),
          );
        return Promise.resolve(jsonResponse([]));
      }),
    );
  };

  const renderWall = (columns = 3): void => {
    render(
      <MemoryRouter initialEntries={['/tv?tv=1']}>
        <TvShellPage>
          <TvShelfPage gridColumns={columns} />
        </TvShellPage>
      </MemoryRouter>,
    );
  };

  const rail = (): HTMLElement => document.querySelector('[data-tv-sidebar]') as HTMLElement;
  const cards = (): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-tv-card]'));
  const cardId = (): string | null | undefined =>
    document.querySelector('[data-tv-card][data-focused="true"]')?.getAttribute('data-card-id');

  it('hands the ring to the rail, expands it, and → lands back on the same line', async () => {
    stubWall();
    renderWall(3);

    await waitFor(() => expect(cards()).toHaveLength(7));
    await waitFor(() => expect(cardId()).toBe('library:series:1'));
    expect(rail().getAttribute('data-expanded')).toBe('false');

    // Second line, first column: the exact case that used to be a dead end.
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(cardId()).toBe('library:series:4');

    fireEvent.keyDown(window, { key: 'ArrowLeft' });

    const library = screen.getByRole('button', { name: 'Biblioteca' });
    expect(document.activeElement).toBe(library);
    expect(rail().getAttribute('data-expanded')).toBe('true');
    // The wall's own selection did not move: the ring is remembered, not lost.
    expect(cardId()).toBe('library:series:4');

    fireEvent.keyDown(library, { key: 'ArrowRight' });

    expect(document.activeElement).toBe(cards()[3]);
    expect(cardId()).toBe('library:series:4');
    expect(rail().getAttribute('data-expanded')).toBe('false');
  });

  it('opens the rail on the very first card, so the edge is never a dead end', async () => {
    stubWall();
    renderWall(3);

    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    // Four presses, the measured gesture: the first one already left the wall.
    for (let press = 0; press < 4; press += 1) {
      const target = (document.activeElement ?? window) as Element;
      if (rail().contains(target)) {
        expect(rail().getAttribute('data-expanded')).toBe('true');
        continue;
      }
      fireEvent.keyDown(target, { key: 'ArrowLeft' });
    }

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Biblioteca' }));
    expect(rail().getAttribute('data-expanded')).toBe('true');
  });

  it('comes back to the rail item that was last focused', async () => {
    stubWall();
    renderWall(3);

    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    // The viewer walks the rail down to «Lançamentos» with ↑/↓, then leaves and comes back.
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    const season = screen.getByRole('button', { name: 'Lançamentos' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Biblioteca' }), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(season);

    fireEvent.keyDown(season, { key: 'ArrowRight' });
    expect(cardId()).toBe('library:series:1');

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(season);
  });
});

/**
 * T69 — an open rail pushes the content instead of covering it.
 *
 * Measured on the television: expanded, the rail was 264px and `.tv-shell-main` still started at
 * 88px, so the rail sat on top of 176px of the wall and `overflow: hidden` cropped the first column
 * of cards. The rule is that the main area follows the rail's *current* width, with the rail's own
 * 180 ms, and the wall reflows inside whatever is left.
 *
 * jsdom paints nothing, so the boxes come from `tv.css` — the same method T62 §3 used: parse the
 * rule blocks and apply them to a 1920×1080 frame. Change a width, a gap, a padding or a column
 * count and these numbers move the way the television would show them.
 */
describe('an open rail pushes the wall (T69)', () => {
  const VIEWPORT = 1920;

  /** The declarations of one rule block, its comments stripped. */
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

  const px = (value: string | undefined, fallback = 0): number => {
    const found = /(-?\d+(?:\.\d+)?)px/.exec(value ?? '');
    return found === null ? fallback : Number(found[1]);
  };

  /** One state's rules: the resting block plus, when expanded, the `[data-expanded]` block. */
  const stateRule = (selector: string, expanded: boolean): Record<string, string> => ({
    ...declarations(selector),
    ...(expanded ? declarations(`${selector}[data-expanded='true']`) : {}),
  });

  /** The width the rail paints, from `.tv-sidebar`. */
  const railWidth = (expanded: boolean): number => px(stateRule('.tv-sidebar', expanded).width);

  /** The width the content reserves for the rail, from `.tv-rail-slot`. */
  const slotWidth = (expanded: boolean): number => px(stateRule('.tv-rail-slot', expanded).width);

  /**
   * The wall at 1920: the number of tracks comes from `grid-template-columns`, the padding and the
   * gap from the same rule — no number here is a copy of a number in the stylesheet.
   */
  const wall = (expanded: boolean): { tracks: number; firstX: number; lastRight: number } => {
    const grid = declarations('.tv-home-grid');
    const repeat = /repeat\(\s*(\d+)\s*,/.exec(grid['grid-template-columns'] ?? '');
    const tracks = repeat === null ? 0 : Number(repeat[1]);
    const gap = px(grid.gap);
    const padding = (grid.padding ?? '0').split(/\s+/).filter((part) => part !== '');
    const paddingX = px(padding[1] ?? padding[0]);
    const mainX = slotWidth(expanded);
    const mainWidth = VIEWPORT - mainX;
    const trackWidth = (mainWidth - 2 * paddingX - (tracks - 1) * gap) / tracks;
    return {
      tracks,
      firstX: mainX + paddingX,
      lastRight: mainX + paddingX + tracks * trackWidth + (tracks - 1) * gap,
    };
  };

  const renderShell = (): void => {
    render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvShellPage>
          <div />
        </TvShellPage>
      </MemoryRouter>,
    );
  };

  const slot = (): HTMLElement => document.querySelector('[data-tv-rail-slot]') as HTMLElement;

  it('reserves exactly the rail’s current width, in both states', () => {
    for (const expanded of [false, true]) {
      // Two boxes that must never disagree: the rail and the slot it lives in.
      expect(slotWidth(expanded), `slot vs rail (expanded: ${String(expanded)})`).toBe(
        railWidth(expanded),
      );
    }
  });

  it('collapsed, leaves today’s frame untouched: 88px of rail, 1832 of wall, six tracks', () => {
    expect(slotWidth(false)).toBe(88);
    expect(VIEWPORT - slotWidth(false)).toBe(1832);
    expect(wall(false).tracks).toBe(6);
    expect(wall(false).firstX).toBe(136);
    expect(wall(false).lastRight).toBe(1872);
  });

  it('expanded, moves the wall to 264 instead of painting over the first column', () => {
    const { tracks, firstX, lastRight } = wall(true);
    // The defect: this was 88 while the rail painted 264.
    expect(slotWidth(true)).toBe(264);
    expect(VIEWPORT - slotWidth(true)).toBe(1656);

    // The first column starts after the rail, and the last card ends inside the main area.
    expect(firstX).toBeGreaterThanOrEqual(264);
    expect(lastRight).toBeLessThanOrEqual(VIEWPORT);
    expect(lastRight).toBeLessThanOrEqual(slotWidth(true) + (VIEWPORT - slotWidth(true)));

    // Six tracks still fit the narrower wall, so the grid keeps its rhythm instead of scrolling.
    expect(tracks).toBe(6);
    expect(firstX).toBe(312);
    expect(lastRight).toBe(1872);
  });

  it('animates the slot with the rail’s own 180 ms, so the push and the width agree', () => {
    const slotRule = declarations('.tv-rail-slot');
    expect(slotRule.width, 'the slot needs a width to animate').toBe('88px');
    expect(slotRule.transition ?? '').toMatch(/width\s+180ms\s+ease/);

    const railRule = declarations('.tv-sidebar');
    const duration = (value: string | undefined): string => /(\d+)ms/.exec(value ?? '')?.[1] ?? '';
    expect(duration(slotRule.transition)).toBe(duration(railRule.transition));
  });

  it('mirrors the rail’s state onto the slot, so the push is driven by the rail itself', () => {
    renderShell();
    const rail = document.querySelector('[data-tv-sidebar]') as HTMLElement;
    expect(rail.getAttribute('data-expanded')).toBe('false');
    expect(slot().getAttribute('data-expanded')).toBe('false');

    fireEvent.keyDown(window, { key: 's' });
    expect(rail.getAttribute('data-expanded')).toBe('true');
    expect(slot().getAttribute('data-expanded')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(rail.getAttribute('data-expanded')).toBe('false');
    expect(slot().getAttribute('data-expanded')).toBe('false');

    // A pointer crossing the rail is the same push: the slot reads the rail, not the other way.
    fireEvent.mouseEnter(rail);
    expect(slot().getAttribute('data-expanded')).toBe('true');
    fireEvent.mouseLeave(rail);
    expect(slot().getAttribute('data-expanded')).toBe('false');
  });
});
