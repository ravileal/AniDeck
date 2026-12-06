import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EPISODE_ROW } from '../tvSeriesScreen';
import type { TvEpisodeRow } from '../episode/row';
import { useSeriesRing } from './useSeriesRing';

/**
 * Where the ring stands and what a removal does to it (T40 §1/§3, T46 §1, T64, T70, T83 §3): the
 * season opens on the on-deck episode, the viewer's own move wins over the screen's suggestion, and
 * a row that leaves never leaves the focus pointing past the end of the list.
 */

const row = (key: string, watched = false): TvEpisodeRow =>
  ({
    key,
    code: key,
    title: key,
    season: 1,
    number: Number(key.slice(-1)),
    episodeId: Number(key.slice(-1)),
    hasFile: false,
    controls: ['download'],
    removal: null,
    progress: watched ? { positionSeconds: 1400, durationSeconds: 1400, watched: true } : null,
  }) as unknown as TvEpisodeRow;

const renderRing = (initialRows: TvEpisodeRow[]) => {
  const disarmDelete = vi.fn();
  const hook = renderHook(
    ({ rows }: { rows: TvEpisodeRow[] }) =>
      useSeriesRing({
        seriesId: 7,
        series: {} as never,
        rows,
        chips: [],
        removalKey: null,
        noticeKey: null,
        disarmDelete,
        activate: vi.fn(),
        handleBack: vi.fn(),
        subfocusRef: { current: null },
        pageRef: { current: null },
        downloadOnly: vi.fn().mockResolvedValue(undefined),
        retryRow: vi.fn(),
        cancelRow: vi.fn().mockResolvedValue(undefined),
        deleteRow: vi.fn().mockResolvedValue(undefined),
        monitorRow: vi.fn().mockResolvedValue(undefined),
        openFailure: vi.fn(),
        activateRow: vi.fn(),
      }),
    { initialProps: { rows: initialRows } },
  );
  return { ...hook, disarmDelete };
};

describe('useSeriesRing', () => {
  it('opens on the season’s on-deck episode', async () => {
    const screen = renderRing([row('S01E1', true), row('S01E2'), row('S01E3')]);

    await waitFor(() => expect(screen.result.current.ringKey).toBe('S01E2'));
    expect(screen.result.current.ringRow).toBe(EPISODE_ROW);
  });

  it('follows the new on-deck episode once the focused one leaves, while unsteered', async () => {
    const screen = renderRing([row('S01E1', true), row('S01E2'), row('S01E3')]);
    await waitFor(() => expect(screen.result.current.ringKey).toBe('S01E2'));

    // The focused episode is gone from the read; the season still has a next one.
    screen.rerender({ rows: [row('S01E1', true), row('S01E3')] });

    await waitFor(() => expect(screen.result.current.ringKey).toBe('S01E3'));
  });

  it('pulls the focus back to the last live row when a steered ring loses its stop', async () => {
    const screen = renderRing([row('S01E1'), row('S01E2')]);
    await waitFor(() => expect(screen.result.current.ringKey).toBe('S01E1'));

    act(() => screen.result.current.ring.focusOn(EPISODE_ROW, 1));
    expect(screen.result.current.ringKey).toBe('S01E2');

    // The viewer was on the last episode and it leaves: the ring lands on the new last one.
    screen.rerender({ rows: [row('S01E1')] });

    await waitFor(() => expect(screen.result.current.ringKey).toBe('S01E1'));
    expect(screen.result.current.ringRow).toBe(EPISODE_ROW);
  });

  it('drops the armed trash on any real ring move', async () => {
    const screen = renderRing([row('S01E1'), row('S01E2')]);
    await waitFor(() => expect(screen.result.current.ringKey).toBe('S01E1'));

    act(() => screen.result.current.ring.focusOn(EPISODE_ROW, 1));

    expect(screen.disarmDelete).toHaveBeenCalled();
  });
});
