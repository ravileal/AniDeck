import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { downloadRef, episodeFactory as episode, episodeRow } from '../../test/episodeRowHarness';
import type { RowHandlers } from '../../test/episodeRowHarness';

/**
 * One press per intent, even when the user presses twice.
 *
 * Two repetitions are measured: the row's own verb, where the page marks the row busy before the
 * request goes out (so the second press lands on a disabled control), and the failure dialog's
 * `Tentar novamente`, which closes the dialog and is the press most likely to be doubled — it asks
 * the api to try the same episode again, and a double submit asks twice.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(cleanup);

const noop = (): void => undefined;

/** A row wired like the page: the handler flips the busy mark before the request would go out. */
function BusyRow({
  initial,
  onGrab,
}: {
  initial: EpisodeDTO;
  onGrab: (target: EpisodeDTO) => void;
}): ReactElement {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const handlers: RowHandlers = {
    onDetails: noop,
    onOpenOptions: noop,
    onRemoveFromQueue: noop,
    onGrab: (target) => {
      onGrab(target);
      setBusyKey(`${target.season}:${target.number}`);
    },
    onCancel: noop,
    onRetry: noop,
    onDeleteFile: noop,
    onArmDelete: noop,
    onMonitor: noop,
    onWatched: noop,
    onRetryPrepare: noop,
    onJumpQueue: noop,
  };
  return episodeRow({ episode: initial, busyKey, handlers }).element;
}

describe('the row verb', () => {
  it('two presses of Baixar, with the row busy after the first, send one grab', () => {
    const onGrab = vi.fn();
    render(<BusyRow initial={episode({ status: 'ready' })} onGrab={onGrab} />);

    const grab = screen.getByRole('button', { name: 'Baixar E02' });
    fireEvent.click(grab);
    expect(onGrab).toHaveBeenCalledTimes(1);

    // The page's mark landed: the control is disabled and the second press is a no-op.
    expect(grab).toHaveProperty('disabled', true);
    fireEvent.click(grab);
    expect(onGrab).toHaveBeenCalledTimes(1);
  });

  it('a row already in flight refuses the press from the first frame', () => {
    const onCancel = vi.fn();
    render(
      episodeRow({
        episode: episode({ status: 'downloading', download: downloadRef() }),
        busyKey: '1:2',
        handlers: { onCancel },
      }).element,
    );

    const cancel = screen.getByRole('button', { name: 'Cancelar o download de E02' });
    expect(cancel).toHaveProperty('disabled', true);
    fireEvent.click(cancel);
    fireEvent.click(cancel);
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('the failure dialog retry', () => {
  const failed = episode({
    status: 'failed',
    download: downloadRef({ state: 'failed', phase: 'failed', lastError: 'no_healthy_peers' }),
  });

  const openDialog = (onRetry: (target: EpisodeDTO) => void): HTMLElement => {
    render(episodeRow({ episode: failed, handlers: { onRetry } }).element);
    fireEvent.click(screen.getByRole('button', { name: 'Por que E02 falhou' }));
    return screen.getByRole('dialog', { name: 'Falha em E02' });
  };

  it('two clicks in the same frame ask the api once', () => {
    const onRetry = vi.fn();
    const dialog = openDialog(onRetry);
    const retry = within(dialog).getByRole('button', { name: 'Tentar novamente' });

    // Both presses land before React commits the dialog's close: the pathological double submit.
    act(() => {
      retry.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      retry.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('after the dialog closes, the same button cannot retry again', () => {
    const onRetry = vi.fn();
    const dialog = openDialog(onRetry);
    const retry = within(dialog).getByRole('button', { name: 'Tentar novamente' });

    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
