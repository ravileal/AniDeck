import { describe, expect, it } from 'vitest';
import { nearestTransport, tvRingAction } from './tvRing';

/**
 * The rules the TV player's ring adds to the library's D-pad: the opening stop, the seek row's
 * deterministic `↓`, the clamped ends, and the way out on `↑`.
 *
 * The boxes are the ones the 1920×1080 route paints (the versioned graph's own): the bar spans the
 * screen, the transport row starts at its left edge, and the settings gear sits on the far right.
 */

type Rect = { x: number; y: number; width: number; height: number };

const element = (id: string, rect: Rect): HTMLElement => {
  const node = document.createElement('button');
  node.id = id;
  node.getBoundingClientRect = () =>
    ({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      left: rect.x,
      top: rect.y,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
    }) as DOMRect;
  return node;
};

const seek = element('pl-seek', { x: 44, y: 919, width: 1832, height: 47 });
const back = element('pl-back', { x: 44, y: 980, width: 56, height: 56 });
const play = element('pl-play', { x: 112, y: 980, width: 56, height: 56 });
const fwd = element('pl-fwd', { x: 180, y: 980, width: 56, height: 56 });
const mute = element('pl-mute', { x: 248, y: 980, width: 56, height: 56 });
const cfg = element('pl-cfg', { x: 1820, y: 980, width: 56, height: 56 });
const exit = element('tv-play-exit', { x: 1780, y: 28, width: 108, height: 50 });
const row = [back, play, fwd, mute, cfg];
const stops = { seek, row, exit };

describe('the seek row', () => {
  it('sends ↓ to the transport control nearest the bar, not the row’s first button', () => {
    expect(nearestTransport(seek, row)).toBe(mute);
    expect(tvRingAction(stops, seek, 'ArrowDown')).toEqual({ kind: 'focus', to: mute });
  });

  it('sends ↑ to the route’s way out instead of hiding the OSD', () => {
    expect(tvRingAction(stops, seek, 'ArrowUp')).toEqual({ kind: 'focus', to: exit });
  });

  it('leaves ← and → on the bar to the library (a seek, not a ring move)', () => {
    expect(tvRingAction(stops, seek, 'ArrowLeft')).toEqual({ kind: 'pass' });
    expect(tvRingAction(stops, seek, 'ArrowRight')).toEqual({ kind: 'pass' });
  });
});

describe('the ends of the transport row', () => {
  it('clamps ← on the first control instead of wrapping to the last', () => {
    expect(tvRingAction(stops, back, 'ArrowLeft')).toEqual({ kind: 'stay' });
  });

  it('clamps → on the last control instead of wrapping to the first', () => {
    expect(tvRingAction(stops, cfg, 'ArrowRight')).toEqual({ kind: 'stay' });
  });

  it('still leaves the inner movements to the library', () => {
    expect(tvRingAction(stops, play, 'ArrowLeft')).toEqual({ kind: 'pass' });
    expect(tvRingAction(stops, play, 'ArrowRight')).toEqual({ kind: 'pass' });
    expect(tvRingAction(stops, play, 'ArrowUp')).toEqual({ kind: 'pass' });
  });
});

describe('the way out', () => {
  it('comes back down to the bar', () => {
    expect(tvRingAction(stops, exit, 'ArrowDown')).toEqual({ kind: 'focus', to: seek });
  });

  it('clamps every other arrow — it is a corner, not a carousel', () => {
    for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowRight']) {
      expect(tvRingAction(stops, exit, key)).toEqual({ kind: 'stay' });
    }
  });

  it('still lets Voltar through to the library from the way out', () => {
    expect(tvRingAction(stops, exit, 'Escape')).toEqual({ kind: 'pass' });
  });

  it('keeps Enter and Space for its own click, never for play-pause', () => {
    expect(tvRingAction(stops, exit, 'Enter')).toEqual({ kind: 'native' });
    expect(tvRingAction(stops, exit, ' ')).toEqual({ kind: 'native' });
  });

  it('does not answer for a focus that is not a stop', () => {
    expect(tvRingAction(stops, document.body, 'ArrowDown')).toEqual({ kind: 'pass' });
    expect(tvRingAction(stops, null, 'ArrowDown')).toEqual({ kind: 'pass' });
  });
});
