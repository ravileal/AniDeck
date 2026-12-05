import { useState } from 'react';
import type { ReactElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EpisodeList } from './EpisodeList';
import type { EpisodeListProps } from './EpisodeList';
import type { TvEpisodeRow } from './row';

/**
 * The failure dialog, opened from the still and walked with the remote (T85, card order §3).
 *
 * `TvFailureDialog.test.tsx` proves the dialog's own ring. This file proves the **wiring**: the `i`
 * corner of a failed row opens it, the focus leaves the season for the only control (the close),
 * `OK` closes it without touching the row's retry, and `Voltar` closes it and gives the focus back.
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
    controls: ['info'],
    seal: null,
    note: null,
    orb: { variant: 'play', percent: 0, minutes: null, partial: false, label: 'não iniciado' },
    upcoming: false,
    synthetic: false,
  }) as unknown as TvEpisodeRow;

const props = (
  onRetry: () => void,
): Omit<EpisodeListProps, 'failureKey' | 'onOpenFailure' | 'onCloseFailure'> => ({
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
    monitor: vi.fn(),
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

/** The screen owns the dialog's open row (T87); this harness is that screen in miniature. */
function Harness({ onRetry }: { onRetry: () => void }): ReactElement {
  const [failureKey, setFailureKey] = useState<string | null>(null);
  return (
    <EpisodeList
      {...props(onRetry)}
      failureKey={failureKey}
      onOpenFailure={setFailureKey}
      onCloseFailure={() => setFailureKey(null)}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe('the failure dialog, opened from the still (T85)', () => {
  it('gives the remote a way in, a way to the only control, and a way out', () => {
    render(<Harness onRetry={vi.fn()} />);

    // 1. The corner exists, and it is the row's press for the failure.
    const info = document.querySelector('[data-info-id="S01E03"]');
    expect(info?.getAttribute('aria-label')).toBe('Por que S01E03 falhou');

    // 2. Opening it takes the focus out of the season and into the close, the only control.
    openDialog();
    expect(document.querySelector('[data-tv-dialog]')).not.toBeNull();
    expect(focusedAction()).toBe('close');
    pressKey('ArrowRight');
    expect(focusedAction()).toBe('close');
    pressKey('ArrowLeft');
    expect(focusedAction()).toBe('close');
    expect(document.querySelector('[data-dialog-action="retry"]')).toBeNull();

    // 3. Voltar closes it, and the focus goes back to the corner that opened it.
    pressKey('Escape');
    expect(document.querySelector('[data-tv-dialog]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-info-id')).toBe('S01E03');
  });

  it('closes with OK and never runs the row retry from inside the dialog', () => {
    const onRetry = vi.fn();
    render(<Harness onRetry={onRetry} />);

    openDialog();
    pressKey('Enter');

    expect(document.querySelector('[data-tv-dialog]')).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
  });
});
