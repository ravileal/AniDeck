import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TvEpisodeRow } from './row';
import { EPISODE_ROW } from '../tvSeriesScreen';
import { useRowSubfocus } from './useRowSubfocus';

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: '4:9',
    code: 'S04E09',
    title: 'Episódio 9',
    season: 4,
    number: 9,
    episodeId: 9,
    hasFile: false,
    cancelItemId: 123,
    controls: ['cancel'],
    removal: null,
    progress: null,
    card: {
      kind: 'downloading',
      percent: 0,
      playable: false,
      transfer: { kind: 'direct', percent: 0, sampleCount: 1 },
    },
    ...overrides,
  }) as unknown as TvEpisodeRow;

describe('useRowSubfocus', () => {
  it('keeps an armed cancel confirmation across a refetch that rebuilds rows', () => {
    const onCancel = vi.fn();
    const hook = renderHook(
      ({ rows }: { rows: TvEpisodeRow[] }) =>
        useRowSubfocus({
          rows,
          focused: { row: EPISODE_ROW, index: 0 },
          removalKey: null,
          noticeKey: null,
          rowAt: (index: number) => rows[index],
          episodeRow: EPISODE_ROW,
          claim: vi.fn(),
          onDownload: vi.fn(),
          onCancel,
          onDelete: vi.fn(),
          onMonitor: vi.fn(),
          onInfo: vi.fn(),
          onPlay: vi.fn(),
        }),
      { initialProps: { rows: [row()] } },
    );

    act(() => hook.result.current.pressCancel(row()));
    expect(hook.result.current.isConfirming('4:9')).toBe(true);

    // refetch replaces row objects
    hook.rerender({ rows: [row()] });
    expect(hook.result.current.isConfirming('4:9')).toBe(true);

    // second press executes cancel
    act(() => hook.result.current.pressCancel(row()));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('keeps an armed cancel confirmation when refetch transiently drops the cancel control', () => {
    const onCancel = vi.fn();
    const hook = renderHook(
      ({ rows }: { rows: TvEpisodeRow[] }) =>
        useRowSubfocus({
          rows,
          focused: { row: EPISODE_ROW, index: 0 },
          removalKey: null,
          noticeKey: null,
          rowAt: (index: number) => rows[index],
          episodeRow: EPISODE_ROW,
          claim: vi.fn(),
          onDownload: vi.fn(),
          onCancel,
          onDelete: vi.fn(),
          onMonitor: vi.fn(),
          onInfo: vi.fn(),
          onPlay: vi.fn(),
        }),
      { initialProps: { rows: [row()] } },
    );

    act(() => hook.result.current.pressCancel(row()));
    expect(hook.result.current.isConfirming('4:9')).toBe(true);

    // transient refetch: same row but controls flicker
    hook.rerender({ rows: [row({ controls: [] })] });
    expect(hook.result.current.isConfirming('4:9')).toBe(true);

    // controls come back
    hook.rerender({ rows: [row()] });
    expect(hook.result.current.isConfirming('4:9')).toBe(true);
  });
});
