import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE_ARM_MS } from '../../components/undo';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import { useDeleteArm } from './useDeleteArm';

/**
 * The armed trash (T64), asserted as the state machine it is: one control at a time, one timer for
 * the window, and every way of losing the question puts the plain trash back.
 */

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: 'S04E01',
    season: 4,
    number: 1,
    episodeId: 14,
    hasFile: true,
    ...overrides,
  }) as unknown as TvEpisodeRow;

const subfocus = (): RowSubfocus => ({ enter: vi.fn() }) as unknown as RowSubfocus;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (overrides: { removingDelete?: string | null } = {}) => {
  const corner = subfocus();
  const clearMessages = vi.fn();
  const hook = renderHook(() =>
    useDeleteArm({
      removingDelete: overrides.removingDelete ?? null,
      subfocusRef: { current: corner },
      clearMessages,
    }),
  );
  return { ...hook, corner, clearMessages };
};

describe('useDeleteArm', () => {
  it('arms one row, enters its trash and clears the screen messages', () => {
    const { result, corner, clearMessages } = setup();
    act(() => result.current.armDelete(row()));
    expect(result.current.armedDelete).toBe('S04E01');
    expect(corner.enter).toHaveBeenCalledWith('S04E01', 'delete');
    expect(clearMessages).toHaveBeenCalledTimes(1);
  });

  it('keeps one armed control at a time: a second arm replaces the first', () => {
    const { result } = setup();
    act(() => result.current.armDelete(row({ key: 'S04E01' })));
    act(() => result.current.armDelete(row({ key: 'S04E02', number: 2 })));
    expect(result.current.armedDelete).toBe('S04E02');
  });

  it('disarms by itself when the window runs out', () => {
    const { result } = setup();
    act(() => result.current.armDelete(row()));
    act(() => {
      vi.advanceTimersByTime(DELETE_ARM_MS - 1);
    });
    expect(result.current.armedDelete).toBe('S04E01');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.armedDelete).toBeNull();
  });

  it('drops the window on disarmDelete, before the timer would', () => {
    const { result } = setup();
    act(() => result.current.armDelete(row()));
    act(() => result.current.disarmDelete());
    expect(result.current.armedDelete).toBeNull();
    act(() => {
      vi.advanceTimersByTime(DELETE_ARM_MS * 2);
    });
    expect(result.current.armedDelete).toBeNull();
  });

  it('arms nothing while a removal is in flight, without a file, or with no api row', () => {
    const removing = setup({ removingDelete: 'S04E01' });
    act(() => removing.result.current.armDelete(row()));
    expect(removing.result.current.armedDelete).toBeNull();

    const plain = setup();
    act(() => plain.result.current.armDelete(row({ hasFile: false })));
    expect(plain.result.current.armedDelete).toBeNull();

    act(() => plain.result.current.armDelete(row({ episodeId: null })));
    expect(plain.result.current.armedDelete).toBeNull();
  });
});
