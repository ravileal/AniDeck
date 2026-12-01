import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSeasonRefresh } from './useSeasonRefresh';

/**
 * The re-read on the way back from the player: the first `pageshow` is the document's own load and
 * must not double the mount's read; every one after it is the api being asked again.
 */

describe('useSeasonRefresh', () => {
  it('skips the load’s own pageshow and reloads on the next one', () => {
    const reload = vi.fn();
    renderHook(() => useSeasonRefresh(reload));

    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(reload).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads when the document becomes visible again, and only from the second time on', () => {
    const reload = vi.fn();
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    renderHook(() => useSeasonRefresh(reload));

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(reload).not.toHaveBeenCalled();
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(reload).toHaveBeenCalledTimes(1);
    state.mockRestore();
  });

  it('leaves no listener behind when the screen unmounts', () => {
    const reload = vi.fn();
    const { unmount } = renderHook(() => useSeasonRefresh(reload));
    unmount();
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(reload).not.toHaveBeenCalled();
  });
});
