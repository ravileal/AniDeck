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
    expect(
      statusTagOf(row(downloading), {
        removal: { active: false },
        pending: null,
        confirming: true,
      }),
    ).toEqual({
      text: 'cancelando',
      tone: 'progress',
    });
  });

  it('keeps in-flight state when not confirming and no cancel pending', () => {
    expect(
      statusTagOf(row(downloading), {
        removal: { active: false },
        pending: null,
        confirming: false,
      }),
    ).toEqual({
      text: 'baixando 42%',
      tone: 'progress',
    });
  });

  it('shows cancelando when a cancel is pending (not error)', () => {
    expect(
      statusTagOf(row({ kind: 'preparing', playable: false }), {
        removal: { active: false },
        pending: { phase: 'queuing', action: 'cancel' },
      }),
    ).toEqual({ text: 'cancelando', tone: 'progress' });
  });

  it('shows baixando over processando when there is real transfer evidence', () => {
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 12,
          cancelable: true,
          playable: false,
          transfer: { kind: 'moving', percent: 12 },
        }),
        { removal: { active: false }, pending: null },
      ),
    ).toEqual({ text: 'baixando 12%', tone: 'progress' });

    // percent evidence even if transfer kind is not "moving"
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 5,
          cancelable: true,
          playable: false,
          transfer: { kind: 'stalled', percent: 5 },
        }),
        { removal: { active: false }, pending: null },
      ),
    ).toEqual({ text: 'baixando 5%', tone: 'progress' });

    // moving but no percent number => baixando (no fake percent)
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 0,
          cancelable: true,
          playable: false,
          transfer: { kind: 'moving', percent: null },
        }),
        { removal: { active: false }, pending: null },
      ),
    ).toEqual({ text: 'baixando', tone: 'progress' });
  });

  it('shows processando when downloading has no transfer evidence', () => {
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 0,
          cancelable: true,
          playable: false,
          transfer: { kind: 'queued', percent: 0 },
        }),
        { removal: { active: false }, pending: null },
      ),
    ).toEqual({ text: 'processando', tone: 'progress' });
  });

  it('shows processando immediately when a download is pending (not ready to download)', () => {
    expect(
      statusTagOf(row({ kind: 'missing' }), {
        removal: { active: false },
        pending: { phase: 'queuing', action: 'download' },
      }),
    ).toEqual({ text: 'processando', tone: 'progress' });

    expect(
      statusTagOf(row({ kind: 'missing' }), {
        removal: { active: false },
        pending: { phase: 'waiting', action: 'download' },
      }),
    ).toEqual({ text: 'processando', tone: 'progress' });
  });

  it('keeps cancelando above baixando/processando and does not show processando on download error', () => {
    expect(
      statusTagOf(row(downloading), {
        removal: { active: false },
        pending: { phase: 'waiting', action: 'cancel' },
      }),
    ).toEqual({ text: 'cancelando', tone: 'progress' });

    // a failed download pending must not be painted as processando
    expect(
      statusTagOf(row({ kind: 'missing' }), {
        removal: { active: false },
        pending: { phase: 'error', action: 'download' },
      }),
    ).toEqual({ text: 'pronto para baixar', tone: 'neutral' });
  });

  it('prefers real baixando evidence over a pending download processando', () => {
    expect(
      statusTagOf(row(downloading), {
        removal: { active: false },
        pending: { phase: 'waiting', action: 'download' },
      }),
    ).toEqual({ text: 'baixando 42%', tone: 'progress' });
  });
});
