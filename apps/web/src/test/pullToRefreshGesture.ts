import { fireEvent } from '@testing-library/react';

/**
 * Test support for spec 83's pull-to-refresh gesture in jsdom.
 *
 * A mobile viewport is simulated only while a test asks for it (`setMobileViewportForPullRefresh`),
 * and `resetPullRefreshViewport` restores the exact descriptors in the suite's `afterEach`. The
 * gesture emits the same `touchstart`/`touchmove`/`touchend` sequence a finger produces.
 */

interface SavedWindowDescriptors {
  innerWidth: PropertyDescriptor | undefined;
  matchMedia: PropertyDescriptor | undefined;
}

let saved: SavedWindowDescriptors | null = null;

const touchPoint = (clientX: number, clientY: number) => ({
  clientX,
  clientY,
  identifier: 1,
  target: null,
});

export function setMobileViewportForPullRefresh(): void {
  if (saved === null) {
    saved = {
      innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
      matchMedia: Object.getOwnPropertyDescriptor(window, 'matchMedia'),
    };
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('max-width: 640px'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

export function resetPullRefreshViewport(): void {
  if (saved === null) return;
  if (saved.innerWidth !== undefined) {
    Object.defineProperty(window, 'innerWidth', saved.innerWidth);
  }
  if (saved.matchMedia !== undefined) {
    Object.defineProperty(window, 'matchMedia', saved.matchMedia);
  } else {
    Reflect.deleteProperty(window, 'matchMedia');
  }
  saved = null;
}

/** Pulls `target` down by `distance` CSS pixels and releases it. */
export function pullToRefreshForTests(target: Element, distance = 110): void {
  fireEvent.touchStart(target, {
    touches: [touchPoint(100, 100)],
    changedTouches: [touchPoint(100, 100)],
  });
  fireEvent.touchMove(target, {
    touches: [touchPoint(100, 100 + distance)],
    changedTouches: [touchPoint(100, 100 + distance)],
  });
  fireEvent.touchEnd(target, {
    touches: [],
    changedTouches: [touchPoint(100, 100 + distance)],
  });
}
