import { describe, expect, it } from 'vitest';
import { nearestTransport, tvRingAction } from './tvRing';

/**
 * The rules the TV player's ring adds to the library's D-pad: the opening stop, the seek row's
 * deterministic `↓`, the clamped ends, and the top of the ring — the bar, with no way-out stop
 * above it (the remote's Voltar is the exit, and it is not a ring movement).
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
const row = [back, play, fwd, mute, cfg];
const stops = { seek, row };

describe('the seek row', () => {
  it('sends ↓ to the transport control nearest the bar, not the row’s first button', () => {
    expect(nearestTransport(seek, row)).toBe(mute);
    expect(tvRingAction(stops, seek, 'ArrowDown')).toEqual({ kind: 'focus', to: mute });
  });

  it('clamps ↑ on the bar instead of hiding the OSD: nothing is painted above it', () => {
    expect(tvRingAction(stops, seek, 'ArrowUp')).toEqual({ kind: 'stay' });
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

describe('the top of the ring', () => {
  it('has no way-out stop: the bar is the last stop upwards, on every row control too', () => {
    // Every stop that is not the bar hands `↑` to the library, which walks the ring up the row and
    // then to the bar — and the bar clamps (`seekAction`), so the walk terminates there.
    for (const control of row) {
      expect(tvRingAction(stops, control, 'ArrowUp')).toEqual({ kind: 'pass' });
    }
    expect(tvRingAction(stops, seek, 'ArrowUp')).toEqual({ kind: 'stay' });
  });

  it('still lets Voltar through to the library from every stop', () => {
    for (const control of [seek, ...row]) {
      expect(tvRingAction(stops, control, 'Escape')).toEqual({ kind: 'pass' });
    }
  });

  it('does not answer for a focus that is not a stop', () => {
    expect(tvRingAction(stops, document.body, 'ArrowDown')).toEqual({ kind: 'pass' });
    expect(tvRingAction(stops, null, 'ArrowDown')).toEqual({ kind: 'pass' });
  });
});
