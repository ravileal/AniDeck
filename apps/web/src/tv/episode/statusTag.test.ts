import { describe, expect, it } from 'vitest';
import type { TvEpisodeRow } from './row';
import { statusTagOf } from './statusTag';

const row = (card: TvEpisodeRow['card'], monitored = false): TvEpisodeRow =>
  ({ card, monitored }) as unknown as TvEpisodeRow;

const downloading = {
  kind: 'downloading',
  percent: 42,
  cancelable: true,
  playable: true,
  transfer: { kind: 'moving', percent: 42 },
} as const;

describe('statusTagOf', () => {
  it('shows cancelando when confirming (1st click), even without a pending cancel action', () => {
    expect(statusTagOf(row(downloading), { active: false }, null, true)).toEqual({
      text: 'cancelando',
      tone: 'progress',
    });
  });

  it('keeps in-flight state when not confirming and no cancel pending', () => {
    expect(statusTagOf(row(downloading), { active: false }, null, false)).toEqual({
      text: 'baixando 42%',
      tone: 'progress',
    });
  });

  it('shows cancelando when a cancel is pending (not error)', () => {
    expect(
      statusTagOf(
        row({ kind: 'preparing', playable: false }),
        { active: false },
        {
          phase: 'queuing',
          action: 'cancel',
        },
      ),
    ).toEqual({ text: 'cancelando', tone: 'progress' });
  });
});
