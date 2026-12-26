import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { MutableRefObject, RefObject } from 'react';
import { useSeriesCentre } from './useSeriesCentre';
import type { TvFocus } from '../useTvFocus';

const rect = (top: number, bottom: number): DOMRect =>
  ({
    top,
    bottom,
    left: 0,
    right: 800,
    width: 800,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

const mountPage = (): {
  pageRef: RefObject<HTMLElement>;
  scrollTop: () => number;
  writes: () => number;
  reset: (value: number) => void;
} => {
  const page = document.createElement('div');
  const list = document.createElement('ol');
  list.setAttribute('data-tv-shelf', '');
  const card = document.createElement('div');
  card.setAttribute('data-tv-card', '');
  card.setAttribute('data-focused', 'true');
  list.append(card);
  page.append(list);
  document.body.append(page);

  let scroll = 100;
  let writes = 0;
  Object.defineProperty(list, 'scrollTop', {
    configurable: true,
    get: () => scroll,
    set: (next: number) => {
      writes += 1;
      scroll = next;
    },
  });
  Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 2000 });
  Object.defineProperty(list, 'clientHeight', { configurable: true, value: 600 });
  list.getBoundingClientRect = () => rect(0, 600);
  card.getBoundingClientRect = () => rect(500, 630);

  return {
    pageRef: { current: page },
    scrollTop: () => scroll,
    writes: () => writes,
    reset: (value: number) => {
      scroll = value;
      writes = 0;
    },
  };
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

const renderCentre = (
  pageRef: RefObject<HTMLElement>,
  pointerFocus: MutableRefObject<TvFocus | null>,
) =>
  renderHook(
    ({ focused, rowCount }: { focused: TvFocus; rowCount: number }) =>
      useSeriesCentre(pageRef, focused, rowCount, pointerFocus),
    { initialProps: { focused: { row: 1, index: 0 }, rowCount: 4 } },
  );

describe('useSeriesCentre — supressão só do commit de foco por ponteiro (spec 76 P3.1)', () => {
  it('mudança de rowCount depois de foco por ponteiro volta a centralizar', () => {
    const layout = mountPage();
    const pointerFocus: MutableRefObject<TvFocus | null> = { current: null };
    const hook = renderCentre(layout.pageRef, pointerFocus);

    // Initial focus is not pointer: it centres (100 + 265).
    expect(layout.scrollTop()).toBe(365);

    layout.reset(100);
    const pointer = { row: 1, index: 1 };
    pointerFocus.current = pointer;
    hook.rerender({ focused: pointer, rowCount: 4 });
    expect(layout.scrollTop()).toBe(100);
    expect(layout.writes()).toBe(0);

    // Same stop, rows grew: that is a layout/data change, not the pointer's focus move.
    hook.rerender({ focused: pointer, rowCount: 5 });
    expect(layout.scrollTop()).toBe(365);
    expect(layout.writes()).toBe(1);
  });

  it('resize e pageshow continuam centralizando depois de foco por ponteiro', () => {
    const layout = mountPage();
    const pointerFocus: MutableRefObject<TvFocus | null> = { current: null };
    const hook = renderCentre(layout.pageRef, pointerFocus);

    layout.reset(100);
    const pointer = { row: 1, index: 1 };
    pointerFocus.current = pointer;
    hook.rerender({ focused: pointer, rowCount: 4 });
    expect(layout.scrollTop()).toBe(100);

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(layout.scrollTop()).toBe(365);

    layout.reset(100);
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(layout.scrollTop()).toBe(365);
  });
});
