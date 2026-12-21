import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import { seriesChips } from '../tvSeriesScreen';
import { BACK_ROW, CHIP_ROW, EPISODE_ROW, REMOVE_ROW } from '../tvSeriesScreen';
import { useSeriesActivate } from './useSeriesActivate';

/**
 * The screen's OK, stop by stop (T40 §1, T70, T83 §1). The ring names a stop and this table says
 * what it means; each case here is one stop, because "a press did the wrong verb" is the bug this
 * function exists to make impossible.
 */

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: 'S04E01',
    season: 4,
    number: 1,
    episodeId: 14,
    hasFile: true,
    canWatchNow: false,
    answer: null,
    card: { kind: 'missing' },
    ...overrides,
  }) as unknown as TvEpisodeRow;

const subfocus = (entry: { key: string; verb: string } | null): RowSubfocus =>
  ({ current: () => entry }) as unknown as RowSubfocus;

const setup = (
  overrides: {
    rows?: TvEpisodeRow[];
    removalKey?: string | null;
    noticeKey?: string | null;
    entry?: { key: string; verb: string } | null;
  } = {},
) => {
  const handlers = {
    leaveToLibrary: vi.fn(),
    applySituation: vi.fn(),
    removeSeriesNow: vi.fn(),
    downloadOnly: vi.fn().mockResolvedValue(undefined),
    activateRow: vi.fn(),
    startWatch: vi.fn().mockResolvedValue(undefined),
    retryRow: vi.fn(),
    openFailure: vi.fn(),
  };
  const rows = overrides.rows ?? [row()];
  const { result } = renderHook(() =>
    useSeriesActivate({
      chips: seriesChips({ monitored: true, autoDownload: true }),
      rows,
      removalKey: overrides.removalKey ?? null,
      subfocusRef: { current: subfocus(overrides.entry ?? null) },
      ...handlers,
    }),
  );
  return { activate: result.current, ...handlers, rows };
};

describe('useSeriesActivate', () => {
  it('leaves for the shelf on the back stop', () => {
    const screen = setup();
    screen.activate({ row: BACK_ROW, index: 0 });
    expect(screen.leaveToLibrary).toHaveBeenCalledTimes(1);
    expect(screen.activateRow).not.toHaveBeenCalled();
  });

  it('removes the series on the removal stop', () => {
    const screen = setup();
    screen.activate({ row: REMOVE_ROW, index: 0 });
    expect(screen.removeSeriesNow).toHaveBeenCalledTimes(1);
  });

  it('applies the situation the chip stop names, and nothing for a stop with no chip', () => {
    const screen = setup();
    screen.activate({ row: CHIP_ROW, index: 0 });
    expect(screen.applySituation).toHaveBeenCalledWith('downloading');
    screen.activate({ row: CHIP_ROW, index: 9 });
    expect(screen.applySituation).toHaveBeenCalledTimes(1);
  });

  it('swallows the OK of a removal-owned row — the notice offers no press (T85)', () => {
    const owned = setup({ removalKey: 'S04E01', noticeKey: 'S04E01' });
    owned.activate({ row: EPISODE_ROW, index: 0 });
    expect(owned.activateRow).not.toHaveBeenCalled();
    expect(owned.startWatch).not.toHaveBeenCalled();

    // The write in flight: the same silence, no verb at all.
    const busy = setup({ removalKey: 'S04E01', noticeKey: null });
    busy.activate({ row: EPISODE_ROW, index: 0 });
    expect(busy.activateRow).not.toHaveBeenCalled();
    expect(busy.startWatch).not.toHaveBeenCalled();
  });

  it('downloads from an entered download corner instead of opening the player', () => {
    const screen = setup({
      rows: [row()],
      entry: { key: 'S04E01', verb: 'download' },
    });
    screen.activate({ row: EPISODE_ROW, index: 0 }, 'key');
    expect(screen.downloadOnly).toHaveBeenCalledTimes(1);
    expect(screen.activateRow).not.toHaveBeenCalled();
  });

  it('plays through the answer the downloaded card grants play for', () => {
    const screen = setup({ rows: [row({ card: { kind: 'downloaded' } })] });
    screen.activate({ row: EPISODE_ROW, index: 0 });
    expect(screen.activateRow).toHaveBeenCalledTimes(1);
    expect(screen.startWatch).not.toHaveBeenCalled();
  });

  it('spec 58: a neutral unanswered file retries verification, never play/watch by has_file', () => {
    const screen = setup({
      rows: [row({ card: { kind: 'unanswered' }, answer: { enabled: true } as never })],
    });
    screen.activate({ row: EPISODE_ROW, index: 0 });
    expect(screen.retryRow).toHaveBeenCalledTimes(1);
    expect(screen.activateRow).not.toHaveBeenCalled();
    expect(screen.startWatch).not.toHaveBeenCalled();
  });

  it('asks the api for an episode it has no answer for, when the row can watch now', () => {
    const screen = setup({ rows: [row({ canWatchNow: true })] });
    screen.activate({ row: EPISODE_ROW, index: 0 });
    expect(screen.startWatch).toHaveBeenCalledTimes(1);
    expect(screen.activateRow).not.toHaveBeenCalled();
  });

  it('retries on a failed row, and never opens the dialog from the card’s own OK (T87)', () => {
    const screen = setup({
      rows: [
        row({
          card: { kind: 'failed', reason: 'download_failed', retryable: true },
          canWatchNow: true,
        }),
      ],
    });
    screen.activate({ row: EPISODE_ROW, index: 0 });
    expect(screen.retryRow).toHaveBeenCalledTimes(1);
    expect(screen.openFailure).not.toHaveBeenCalled();
    expect(screen.startWatch).not.toHaveBeenCalled();
    expect(screen.activateRow).not.toHaveBeenCalled();
  });

  it('does nothing on a stop past the end of the season', () => {
    const screen = setup();
    screen.activate({ row: EPISODE_ROW, index: 5 });
    expect(screen.activateRow).not.toHaveBeenCalled();
    expect(screen.startWatch).not.toHaveBeenCalled();
    expect(screen.downloadOnly).not.toHaveBeenCalled();
  });
});
