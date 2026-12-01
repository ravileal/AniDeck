import { afterEach, describe, expect, it } from 'vitest';
import { CARD_MARGIN, bandOf } from './scroll';

/**
 * `bandOf` — the window a scrollport actually offers. `scrollDeltaFor` and the wired pass are
 * covered by the page's suite; what is left is the arithmetic of *which* pixels count: the part of
 * the scrollport that is on screen, minus the padding it paints, minus the ring's breathing room.
 */

const setViewport = (height: number): void => {
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
};

const scroller = (rect: { top: number; bottom: number }, padding: string): HTMLElement => {
  const element = document.createElement('div');
  element.style.padding = padding;
  element.getBoundingClientRect = () =>
    ({ top: rect.top, bottom: rect.bottom, height: rect.bottom - rect.top }) as DOMRect;
  document.body.append(element);
  return element;
};

afterEach(() => {
  setViewport(768);
  document.body.replaceChildren();
});

describe('bandOf', () => {
  it('insets the scrollport by its own padding and the ring margin', () => {
    setViewport(1080);
    const page = scroller({ top: 0, bottom: 1080 }, '24px 0px 64px');

    expect(bandOf(page)).toEqual({
      top: 24 + CARD_MARGIN,
      bottom: 1080 - 64 - CARD_MARGIN,
    });
  });

  it('counts only the part of the scrollport that is on screen', () => {
    setViewport(1080);
    // A page that starts 40px down and runs past the bottom of the window.
    const page = scroller({ top: 40, bottom: 1400 }, '0px');

    expect(bandOf(page)).toEqual({ top: 40 + CARD_MARGIN, bottom: 1080 - CARD_MARGIN });
  });

  it('never offers a band shorter than one pixel', () => {
    setViewport(300);
    const page = scroller({ top: 0, bottom: 300 }, '200px 0px 200px');

    const band = bandOf(page);
    expect(band.top).toBe(200 + CARD_MARGIN);
    expect(band.bottom).toBe(band.top + 1);
  });
});
