import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE_ARM_MS } from '../../components/undo';
import { episodeFixture } from './fixtures';
import { useDeleteArm } from './useDeleteArm';

/**
 * The armed trash of a row (T64).
 *
 * Nothing is written on the first click: the control becomes the question for `DELETE_ARM_MS`, a
 * second arm replaces the first, and a press anywhere else — but not on the armed control itself —
 * is the answer "not this one".
 */
const first = episodeFixture({ number: 1 });
const second = episodeFixture({ number: 2 });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('useDeleteArm', () => {
  it('arms the row and drops it on its own after the window', () => {
    const { result } = renderHook(() => useDeleteArm());
    expect(result.current.armedKey).toBeNull();

    act(() => result.current.arm(first));
    expect(result.current.armedKey).toBe('1:1');

    act(() => vi.advanceTimersByTime(DELETE_ARM_MS));
    expect(result.current.armedKey).toBeNull();
  });

  it('replaces the armed row instead of stacking windows', () => {
    const { result } = renderHook(() => useDeleteArm());

    act(() => result.current.arm(first));
    act(() => result.current.arm(second));
    expect(result.current.armedKey).toBe('1:2');

    // The first row's timer was cleared, so only the second one can still expire.
    act(() => vi.advanceTimersByTime(DELETE_ARM_MS));
    expect(result.current.armedKey).toBeNull();
  });

  it('disarms on a press somewhere else', () => {
    const { result } = renderHook(() => useDeleteArm());
    act(() => result.current.arm(first));

    fireEvent.pointerDown(document.body);
    expect(result.current.armedKey).toBeNull();
  });

  it('keeps the arming when the press is the armed control itself', () => {
    const { result } = renderHook(() => useDeleteArm());
    const armed = document.createElement('button');
    armed.className = 'episode-verb';
    armed.dataset.armed = 'true';
    document.body.append(armed);
    act(() => result.current.arm(first));

    fireEvent.pointerDown(armed);
    expect(result.current.armedKey).toBe('1:1');

    // …and a press outside it is still the answer.
    fireEvent.pointerDown(document.body);
    expect(result.current.armedKey).toBeNull();
  });

  it('can be disarmed on demand', () => {
    const { result } = renderHook(() => useDeleteArm());
    act(() => result.current.arm(first));

    act(() => result.current.disarm());
    expect(result.current.armedKey).toBeNull();
    // The timer was dropped with the window, so nothing re-arms later.
    act(() => vi.advanceTimersByTime(DELETE_ARM_MS));
    expect(result.current.armedKey).toBeNull();
  });
});
