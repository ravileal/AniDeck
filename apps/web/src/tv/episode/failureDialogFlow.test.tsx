import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EpisodeList } from './EpisodeList';
import type { EpisodeListProps } from './EpisodeList';
import type { TvEpisodeRow } from './row';

/**
 * The failure dialog, opened from the still and walked with the remote (T85).
 *
 * `TvFailureDialog.test.tsx` proves the dialog's own ring. This file proves the **wiring**: the `i`
 * corner of a failed row opens it, the focus leaves the season for the dialog's first action, the
 * remote walks both buttons and wraps, `OK` runs the retry, and `Voltar` closes it. It is the half
 * the owner could not do at all — the dialog used to be a desktop `Modal` with no remote path in or
 * out.
 */

const failed = (): TvEpisodeRow =>
  ({
    key: 'S01E03',
    code: 'S01E03',
    title: 'Episódio 3',
    season: 1,
    number: 3,
    episodeId: 33,
    hasFile: false,
    card: { kind: 'failed', reason: 'no_healthy_peers', retryable: true },
    controls: ['download', 'info'],
    seal: null,
    note: null,
    orb: { variant: 'play', percent: 0, minutes: null, partial: false, label: 'não iniciado' },
    upcoming: false,
    synthetic: false,
  }) as unknown as TvEpisodeRow;

const props = (onRetry: () => void): EpisodeListProps => ({
  rows: [failed()],
  ring: { stopOf: () => 0, registerCard: () => () => undefined, isFocused: () => true },
  subfocus: {
    verbOf: () => null,
    isConfirming: () => false,
    clear: vi.fn(),
    enter: vi.fn(),
    pressCancel: vi.fn(),
    answerCancel: vi.fn(),
    leave: vi.fn(),
    current: () => null,
  },
  removal: { key: null, noticeKey: null, busyKey: null },
  pending: null,
  armedKey: null,
  seriesTitle: 'Tokyo Revengers',
  press: (action) => action,
  actions: {
    activate: vi.fn(),
    download: vi.fn(),
    cancel: vi.fn(),
    delete: vi.fn(),
    retry: onRetry,
    focusAt: vi.fn(),
    activateAt: vi.fn(),
  },
});

const focusedAction = (): string | null =>
  document.activeElement?.getAttribute('data-dialog-action') ?? null;

/** A browser focuses the pressed button before it fires `click`; jsdom does not, so we do. */
const openDialog = (): void => {
  const info = document.querySelector<HTMLButtonElement>('[data-info-id="S01E03"]');
  if (info === null) throw new Error('the failed row drew no info corner');
  info.focus();
  fireEvent.click(info);
};

const pressKey = (key: string): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
};

afterEach(() => {
  cleanup();
});

describe('the failure dialog, opened from the still (T85)', () => {
  it('gives the remote a way in, a way across and a way out', () => {
    render(<EpisodeList {...props(vi.fn())} />);

    // 1. The corner exists, and it is the row's press for the failure.
    const info = document.querySelector('[data-info-id="S01E03"]');
    expect(info?.getAttribute('aria-label')).toBe('Por que S01E03 falhou');

    // 2. Opening it takes the focus out of the season and into the dialog's first action.
    openDialog();
    expect(document.querySelector('[data-tv-dialog]')).not.toBeNull();
    const walk: Array<string | null> = [focusedAction()];

    // 3. The remote walks both buttons and wraps, in this order.
    pressKey('ArrowRight');
    walk.push(focusedAction());
    pressKey('ArrowRight');
    walk.push(focusedAction());
    pressKey('ArrowLeft');
    walk.push(focusedAction());
    expect(walk).toEqual(['retry', 'close', 'retry', 'close']);

    // 4. Voltar closes it, and the focus goes back to the corner that opened it.
    pressKey('Escape');
    expect(document.querySelector('[data-tv-dialog]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-info-id')).toBe('S01E03');
  });

  it('runs the retry with OK and closes the dialog in the same press', () => {
    const onRetry = vi.fn();
    render(<EpisodeList {...props(onRetry)} />);

    openDialog();
    pressKey('Enter');

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-tv-dialog]')).toBeNull();
  });
});
