import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE_ARM_MS } from '../components/undo';
import type { ArmedDeleteOptions } from './useArmedDelete';
import { useArmedDelete } from './useArmedDelete';

/**
 * The armed trash (T64), asserted as the one state machine both screens now share: one armed
 * control at a time, one timer for the window, and every way of losing the question — the second
 * press, the clock and the unmount — puts the plain trash back.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const setup = (options: Partial<ArmedDeleteOptions<string>> = {}) =>
  renderHook(() => useArmedDelete({ keyOf: (row: string) => row, ...options }));

describe('useArmedDelete', () => {
  it('arms a row: the first press writes nothing and leaves one key armed', () => {
    const { result } = setup();
    expect(result.current.armedKey).toBeNull();

    act(() => result.current.arm('S01E01'));
    expect(result.current.armedKey).toBe('S01E01');
  });

  it('disarms on the second press, without waiting for the window', () => {
    const { result } = setup();
    act(() => result.current.arm('S01E01'));

    // The screen's second press is the decision: the write runs elsewhere and this is the drop.
    act(() => result.current.disarm());
    expect(result.current.armedKey).toBeNull();

    act(() => vi.advanceTimersByTime(DELETE_ARM_MS * 2));
    expect(result.current.armedKey).toBeNull();
  });

  it('keeps one armed control at a time: another arm replaces the first', () => {
    const { result } = setup();
    act(() => result.current.arm('S01E01'));
    act(() => result.current.arm('S01E02'));
    expect(result.current.armedKey).toBe('S01E02');

    // The first row's timer was cleared: only the replacement can expire.
    act(() => vi.advanceTimersByTime(DELETE_ARM_MS));
    expect(result.current.armedKey).toBeNull();
  });

  it('disarms by itself when the window runs out, and not one tick before', () => {
    const { result } = setup();
    act(() => result.current.arm('S01E01'));

    act(() => vi.advanceTimersByTime(DELETE_ARM_MS - 1));
    expect(result.current.armedKey).toBe('S01E01');

    act(() => vi.advanceTimersByTime(1));
    expect(result.current.armedKey).toBeNull();
  });

  it('drops the window and its timer when the screen unmounts', () => {
    const { result, unmount } = setup();
    act(() => result.current.arm('S01E01'));
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs the screen's own effect of arming, with the key and only on the arm", () => {
    const onArm = vi.fn();
    const { result } = setup({ onArm });
    act(() => result.current.arm('S01E01'));
    expect(onArm).toHaveBeenCalledWith('S01E01');

    act(() => result.current.disarm());
    expect(onArm).toHaveBeenCalledTimes(1);
  });

  it('disarms on a press somewhere else, but not on the armed control itself', () => {
    const armed = document.createElement('button');
    armed.className = 'episode-verb';
    armed.dataset.armed = 'true';
    document.body.append(armed);

    const { result } = setup({ disarmOnOutsidePress: true });
    act(() => result.current.arm('S01E01'));

    fireEvent.pointerDown(armed);
    expect(result.current.armedKey).toBe('S01E01');

    fireEvent.pointerDown(document.body);
    expect(result.current.armedKey).toBeNull();
  });
});
