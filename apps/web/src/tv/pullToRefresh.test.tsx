import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TvDetailShell } from './TvDetailShell';
import { TvShellPage } from './TvShellPage';
import {
  PULL_REFRESH_MAX_PX,
  PULL_REFRESH_THRESHOLD_PX,
  TvRefreshProvider,
  useTvRefresh,
  useTvRefreshHandler,
} from './pullToRefresh';
import type { RefreshHandler } from './pullToRefresh';

/**
 * Spec 83 — pull-to-refresh.
 *
 * The gesture lives in the shell (`TvRefreshProvider`): a screen registers its reload, the shell
 * listens to touch events only when the active scrollport is at the top and the viewport is
 * mobile (or the app runtime), and an accessible indicator follows the pull with resistance.
 * States measured before (idle at the top), during (below and above the threshold), and after
 * (handler pending, then settled), with both the positive and the negative assertion at each point.
 */

const touchPoint = (x: number, y: number) => ({
  clientX: x,
  clientY: y,
  identifier: 1,
  target: null,
});

const touchStart = (target: Element, x = 100, y = 100): void => {
  fireEvent.touchStart(target, {
    touches: [touchPoint(x, y)],
    changedTouches: [touchPoint(x, y)],
  });
};

const touchMove = (target: Element, x: number, y: number): void => {
  fireEvent.touchMove(target, {
    touches: [touchPoint(x, y)],
    changedTouches: [touchPoint(x, y)],
  });
};

const touchEnd = (target: Element, x = 100, y = 100): void => {
  fireEvent.touchEnd(target, { touches: [], changedTouches: [touchPoint(x, y)] });
};

const touchCancel = (target: Element, x = 100, y = 100): void => {
  fireEvent.touchCancel(target, { touches: [], changedTouches: [touchPoint(x, y)] });
};

const pull = (target: Element, distance: number): void => {
  touchStart(target);
  touchMove(target, 100, 100 + distance);
};

const originalMatchMedia = window.matchMedia;

const setViewport = (width: number): void => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: width <= 640 && query.includes('max-width: 640px'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
};

const deferred = <T,>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

function RegisterHandler({ handler }: { handler: RefreshHandler }): null {
  useTvRefreshHandler(handler);
  return null;
}

/** Screen using the raw context API (the same pair the shell exposes to its screens). */
function ContextRegister({ handler }: { handler: RefreshHandler }): null {
  const { registerRefresh } = useTvRefresh();
  useEffect(() => registerRefresh(handler), [handler, registerRefresh]);
  return null;
}

const renderHarness = (
  handler?: RefreshHandler,
  options: { useRawContext?: boolean; asChild?: boolean } = {},
): {
  content: HTMLElement;
  field: HTMLElement;
  scrollport: HTMLElement;
  view: ReturnType<typeof render>;
} => {
  const registrar =
    handler === undefined ? null : options.useRawContext ? (
      <ContextRegister handler={handler} />
    ) : (
      <RegisterHandler handler={handler} />
    );
  const view = render(
    <TvRefreshProvider>
      <div data-testid="scrollport" style={{ overflowY: 'auto' }}>
        <p data-testid="content">conteúdo</p>
        <input data-testid="field" />
        <select data-testid="select">
          <option value="a">a</option>
        </select>
        {registrar}
      </div>
    </TvRefreshProvider>,
  );
  return {
    content: screen.getByTestId('content'),
    field: screen.getByTestId('field'),
    scrollport: screen.getByTestId('scrollport'),
    view,
  };
};

const pullShift = (): number => {
  const raw = document.documentElement.style.getPropertyValue('--tv-refresh-pull');
  return raw === '' ? 0 : Number.parseFloat(raw);
};

const phase = (): string | null => document.documentElement.getAttribute('data-tv-refresh');

const css = (): string => {
  const file = ['apps/web/src/tv/pullToRefresh.css', 'src/tv/pullToRefresh.css']
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
  return file === undefined ? '' : readFileSync(file, 'utf8');
};

beforeEach(() => {
  setViewport(390);
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as Window & { __TAURI__?: unknown }).__TAURI__;
  delete document.documentElement.dataset.tvRefresh;
  document.documentElement.style.removeProperty('--tv-refresh-pull');
  vi.restoreAllMocks();
});

describe('spec 83 — gesture states before / during / after', () => {
  it('before: at the top with nothing pulled there is no indicator and the handler is not called', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    renderHarness(handler);

    expect(screen.queryByRole('status')).toBeNull();
    expect(phase()).toBeNull();
    expect(pullShift()).toBe(0);
    expect(handler).not.toHaveBeenCalled();
  });

  it('during below the threshold: indicator follows the finger with resistance and says «Puxe para atualizar»', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, 40);

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Puxe para atualizar');
    expect(status.textContent).not.toContain('Solte para atualizar');
    expect(status.textContent).not.toContain('Atualizando');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(phase()).toBe('pulling');
    expect(pullShift()).toBeGreaterThan(0);
    // Resistance: the content shifts less than the finger travelled.
    expect(pullShift()).toBeLessThan(40);
    expect(handler).not.toHaveBeenCalled();

    touchEnd(content, 100, 140);
    expect(screen.queryByRole('status')).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });

  it('during above the threshold: the copy switches to «Solte para atualizar» and release runs the handler once', async () => {
    const gate = deferred<void>();
    const handler = vi.fn<RefreshHandler>(() => gate.promise);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 20);

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Solte para atualizar');
    expect(phase()).toBe('armed');
    expect(pullShift()).toBeGreaterThan(0);
    expect(pullShift()).toBeLessThan(PULL_REFRESH_THRESHOLD_PX + 20);
    expect(handler).not.toHaveBeenCalled();

    touchEnd(content, 100, 100 + PULL_REFRESH_THRESHOLD_PX + 20);

    expect(handler).toHaveBeenCalledTimes(1);
    // While the promise is pending: indicator says «Atualizando…» and stays mounted.
    const busy = screen.getByRole('status');
    expect(busy.textContent).toContain('Atualizando…');
    expect(busy.textContent).not.toContain('Solte para atualizar');
    expect(phase()).toBe('refreshing');
    // The content returns while the indicator stays.
    expect(pullShift()).toBe(0);

    gate.resolve();
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(phase()).toBeNull();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('after: a rejected handler still clears the indicator and never alerts', async () => {
    const gate = deferred<void>();
    const handler = vi.fn<RefreshHandler>(() => gate.promise);
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX);
    touchEnd(content);
    expect(screen.getByRole('status').textContent).toContain('Atualizando…');

    gate.reject(new Error('falhou'));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(alertSpy).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a synchronous void handler also ends the refresh state', async () => {
    const handler = vi.fn<RefreshHandler>(() => {
      /* synchronous reload */
    });
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 10);
    touchEnd(content);

    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('blocks a second trigger while the refresh promise is still pending', async () => {
    const gate = deferred<void>();
    const handler = vi.fn<RefreshHandler>(() => gate.promise);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 10);
    touchEnd(content);
    expect(handler).toHaveBeenCalledTimes(1);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 50);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toContain('Atualizando…');
    touchEnd(content);
    expect(handler).toHaveBeenCalledTimes(1);

    gate.resolve();
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('touchcancel while armed resets without calling the handler', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 20);
    expect(screen.getByRole('status')).not.toBeNull();

    touchCancel(content);
    expect(screen.queryByRole('status')).toBeNull();
    expect(phase()).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('spec 83 — gesture guards', () => {
  it('does not trigger when the scrollport is not at the top', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content, scrollport } = renderHarness(handler);
    scrollport.scrollTop = 12;

    pull(content, PULL_REFRESH_THRESHOLD_PX + 30);
    expect(screen.queryByRole('status')).toBeNull();
    expect(handler).not.toHaveBeenCalled();
    touchEnd(content);
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not trigger on a horizontal gesture', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    touchStart(content, 100, 100);
    touchMove(content, 200, 130);
    expect(screen.queryByRole('status')).toBeNull();
    touchEnd(content, 200, 130);
    expect(screen.queryByRole('status')).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });

  it('cancels an armed pull when a second finger lands and never triggers on release', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 20);
    expect(screen.getByRole('status').textContent).toContain('Solte para atualizar');
    expect(phase()).toBe('armed');
    expect(handler).not.toHaveBeenCalled();

    const first = touchPoint(100, 100);
    const second = { ...touchPoint(160, 180), identifier: 2 };
    fireEvent.touchStart(content, { touches: [first, second], changedTouches: [second] });
    expect(screen.queryByRole('status')).toBeNull();
    expect(phase()).toBeNull();
    expect(pullShift()).toBe(0);

    fireEvent.touchEnd(content, { touches: [], changedTouches: [first] });
    expect(handler).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not trigger when one finger lifts while another touch remains', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 20);
    expect(phase()).toBe('armed');

    fireEvent.touchEnd(content, {
      touches: [{ ...touchPoint(150, 160), identifier: 2 }],
      changedTouches: [touchPoint(100, 100)],
    });
    expect(handler).not.toHaveBeenCalled();
    expect(phase()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('resets the indicator and shift when the pull returns inside the slop', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    touchStart(content);
    touchMove(content, 100, 140);
    expect(phase()).toBe('pulling');
    expect(pullShift()).toBeGreaterThan(0);
    expect(screen.getByRole('status')).not.toBeNull();

    touchMove(content, 100, 104);
    expect(phase()).toBeNull();
    expect(pullShift()).toBe(0);
    expect(screen.queryByRole('status')).toBeNull();

    touchMove(content, 100, 104 + PULL_REFRESH_THRESHOLD_PX + 10);
    expect(phase()).toBe('armed');
    touchEnd(content);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not trigger from an editable field or selection', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { field, content } = renderHarness(handler);
    const select = screen.getByTestId('select');

    pull(field, PULL_REFRESH_THRESHOLD_PX + 30);
    touchEnd(field);
    pull(select, PULL_REFRESH_THRESHOLD_PX + 30);
    touchEnd(select);
    expect(screen.queryByRole('status')).toBeNull();
    expect(handler).not.toHaveBeenCalled();

    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'texto selecionado',
    } as unknown as Selection);
    pull(content, PULL_REFRESH_THRESHOLD_PX + 30);
    touchEnd(content);
    expect(screen.queryByRole('status')).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });

  it('without a registered handler the gesture does nothing visible', () => {
    const { content } = renderHarness();

    pull(content, PULL_REFRESH_THRESHOLD_PX + 30);
    expect(screen.queryByRole('status')).toBeNull();
    expect(phase()).toBeNull();
    expect(pullShift()).toBe(0);
    touchEnd(content);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('is inert on a desktop mouse/width viewport (no indicator, no call)', () => {
    setViewport(1280);
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 30);
    touchEnd(content);
    expect(screen.queryByRole('status')).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });

  it('stays available in the app runtime even on a wide viewport', () => {
    setViewport(1280);
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, PULL_REFRESH_THRESHOLD_PX + 30);
    touchEnd(content);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('caps the visual travel at the maximum shift', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const { content } = renderHarness(handler);

    pull(content, 400);
    expect(pullShift()).toBe(PULL_REFRESH_MAX_PX);
    touchEnd(content);
  });
});

describe('spec 83 — context registration', () => {
  it('raw `useTvRefresh().registerRefresh` registers and unregisters on unmount', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    const screenView = (mounted: boolean): ReactElement => (
      <TvRefreshProvider>
        <div data-testid="scrollport" style={{ overflowY: 'auto' }}>
          <p data-testid="content">conteúdo</p>
          {mounted ? <ContextRegister handler={handler} /> : null}
        </div>
      </TvRefreshProvider>
    );
    const view = render(screenView(true));
    const content = screen.getByTestId('content');

    view.rerender(screenView(false));
    pull(content, PULL_REFRESH_THRESHOLD_PX + 10);
    touchEnd(content);
    expect(screen.queryByRole('status')).toBeNull();
    expect(handler).not.toHaveBeenCalled();

    view.rerender(screenView(true));
    pull(content, PULL_REFRESH_THRESHOLD_PX + 10);
    touchEnd(content);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a newly mounted screen replaces the previous handler', () => {
    const first = vi.fn<RefreshHandler>(() => undefined);
    const second = vi.fn<RefreshHandler>(() => undefined);
    const view = render(
      <TvRefreshProvider>
        <div data-testid="scrollport" style={{ overflowY: 'auto' }}>
          <p data-testid="content">conteúdo</p>
          <RegisterHandler handler={first} />
        </div>
      </TvRefreshProvider>,
    );
    const content = screen.getByTestId('content');

    view.rerender(
      <TvRefreshProvider>
        <div data-testid="scrollport" style={{ overflowY: 'auto' }}>
          <p data-testid="content">conteúdo</p>
          <RegisterHandler handler={second} />
        </div>
      </TvRefreshProvider>,
    );
    pull(content, PULL_REFRESH_THRESHOLD_PX + 10);
    touchEnd(content);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('useTvRefresh outside a provider is a safe no-op', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    render(
      <div style={{ overflowY: 'auto' }}>
        <RegisterHandler handler={handler} />
      </div>,
    );
    fireEvent.touchStart(document.body, { touches: [touchPoint(100, 100)] });
    fireEvent.touchMove(document.body, { touches: [touchPoint(100, 220)] });
    fireEvent.touchEnd(document.body, { touches: [], changedTouches: [touchPoint(100, 220)] });
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('spec 83 — shell integration', () => {
  it('TvShellPage provides the refresh context to its mounted screen', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    render(
      <MemoryRouter initialEntries={['/']}>
        <TvShellPage>
          <div data-testid="shell-content">
            <RegisterHandler handler={handler} />
            <p data-testid="shell-target">tela</p>
          </div>
        </TvShellPage>
      </MemoryRouter>,
    );
    const target = screen.getByTestId('shell-target');

    pull(target, PULL_REFRESH_THRESHOLD_PX + 10);
    expect(screen.getByRole('status').textContent).toContain('Solte para atualizar');
    touchEnd(target);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('TvDetailShell provides the refresh context to the detail screen', () => {
    const handler = vi.fn<RefreshHandler>(() => undefined);
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <TvDetailShell>
          <div data-testid="detail-content">
            <RegisterHandler handler={handler} />
            <p data-testid="detail-target">série</p>
          </div>
        </TvDetailShell>
      </MemoryRouter>,
    );
    const target = screen.getByTestId('detail-target');

    pull(target, PULL_REFRESH_THRESHOLD_PX + 10);
    touchEnd(target);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('spec 83 — indicator styling contract', () => {
  it('ships tokens-only CSS, 12px font floor and reduced-motion handling', () => {
    const source = css();
    expect(source).not.toBe('');

    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '');
    // No literal colours: only theme.css tokens.
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\brgba?\(/);
    expect(stripped).not.toMatch(/\bhsla?\(/);
    expect(stripped).toContain('var(--');

    // Every declared font size respects the 12px floor.
    for (const match of stripped.matchAll(/font-size:\s*([^;]+);/g)) {
      const value = (match[1] ?? '').trim();
      const px = /(-?\d+(?:\.\d+)?)px/.exec(value);
      if (px !== null) expect(Number(px[1])).toBeGreaterThanOrEqual(12);
    }

    // Indicator and spinner have rules plus a reduced-motion opt-out.
    expect(stripped).toContain('.tv-refresh-indicator');
    expect(stripped).toContain('.tv-refresh-spinner');
    expect(stripped).toContain('@media (prefers-reduced-motion: reduce)');
    // The content displacement is only active while pulling/armed.
    expect(stripped).toMatch(/\[data-tv-refresh='(pulling|armed)'\][^{]*\.tv-shell-main/);
    expect(stripped).toMatch(/\[data-tv-refresh='(pulling|armed)'\][^{]*\.tv-detail-main/);
  });
});
