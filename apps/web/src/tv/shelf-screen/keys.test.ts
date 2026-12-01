import { describe, expect, it } from 'vitest';
import { isTypingTarget, shelfPressOf } from './keys';

/**
 * A press, as data. The page's suite fires the keys at `window` and watches the ring move; this
 * states the three guards that decide *whether* a press is the wall's at all — a field's key, the
 * rail's key and an unbound key are the three ways a press is not.
 */

const field = (tagName: string): { tagName: string } => ({ tagName });

describe('shelfPressOf', () => {
  it("reads the remote's six keys as verbs", () => {
    expect(shelfPressOf({ key: 'Enter', target: null })).toEqual({ verb: 'activate' });
    expect(shelfPressOf({ key: 'Escape', target: null })).toEqual({ verb: 'back' });
    // webOS' back key arrives as a raw keyCode and no `key`.
    expect(shelfPressOf({ key: '', keyCode: 461, target: null })).toEqual({ verb: 'back' });
    expect(shelfPressOf({ key: 'ArrowUp', target: null })).toEqual({
      verb: 'vertical',
      direction: -1,
    });
    expect(shelfPressOf({ key: 'ArrowDown', target: null })).toEqual({
      verb: 'vertical',
      direction: 1,
    });
    expect(shelfPressOf({ key: 'ArrowLeft', target: null })).toEqual({
      verb: 'horizontal',
      direction: -1,
    });
    expect(shelfPressOf({ key: 'ArrowRight', target: null })).toEqual({
      verb: 'horizontal',
      direction: 1,
    });
  });

  it('leaves a key it does not know alone', () => {
    expect(shelfPressOf({ key: 'a', target: null })).toBeNull();
    expect(shelfPressOf({ key: ' ', target: null })).toBeNull();
  });

  it('gives a press made in a text field back to the field', () => {
    for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(shelfPressOf({ key: 'ArrowDown', target: field(tag) })).toBeNull();
    }
    expect(shelfPressOf({ key: 'ArrowDown', target: { isContentEditable: true } })).toBeNull();
  });

  it('gives a press made inside the rail back to the rail', () => {
    const rail = document.createElement('div');
    rail.setAttribute('data-tv-rail', '');
    const button = document.createElement('button');
    rail.append(button);

    expect(shelfPressOf({ key: 'ArrowRight', target: button })).toBeNull();
    expect(shelfPressOf({ key: 'Enter', target: button })).toBeNull();
    // A press on the wall behind the rail is the shelf's.
    const wall = document.createElement('button');
    expect(shelfPressOf({ key: 'ArrowRight', target: wall })).toEqual({
      verb: 'horizontal',
      direction: 1,
    });
  });
});

describe('isTypingTarget', () => {
  it('answers false for everything that is not an element', () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(undefined)).toBe(false);
    expect(isTypingTarget('INPUT')).toBe(false);
    expect(isTypingTarget({})).toBe(false);
  });

  it('answers true for the three field tags and any editable element', () => {
    expect(isTypingTarget(field('input'))).toBe(true);
    expect(isTypingTarget(field('textArea'))).toBe(true);
    expect(isTypingTarget(field('select'))).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: false })).toBe(false);
  });
});
