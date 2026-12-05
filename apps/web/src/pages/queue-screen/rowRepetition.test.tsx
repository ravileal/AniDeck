import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { downloadRef, episodeFactory as episode, episodeRow } from '../../test/episodeRowHarness';
import type { RowHandlers } from '../../test/episodeRowHarness';

/**
 * One press per intent, even when the user presses twice.
 *
 * The repetition is measured on the row's own verbs: the page marks the row busy before the request
 * goes out, so a second press lands on a disabled control. The failure dialog has no verb at all —
 * its only action is closing — so the attempt that could be doubled lives on the row, once.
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

describe('the failure dialog has no retry of its own', () => {
  const failed = episode({
    status: 'failed',
    download: downloadRef({ state: 'failed', phase: 'failed', lastError: 'no_healthy_peers' }),
  });

  it('opens with the reason and only the ways out, never a second attempt', () => {
    const onRetry = vi.fn();
    render(episodeRow({ episode: failed, handlers: { onRetry } }).element);
    fireEvent.click(screen.getByRole('button', { name: 'Por que E02 falhou' }));

    const dialog = screen.getByRole('dialog', { name: 'Falha em E02' });
    expect(within(dialog).getByText(/Nenhum par saudável/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(within(dialog).getAllByRole('button')).toHaveLength(2);
    expect(onRetry).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('the row keeps the only attempt: its Tentar novamente is the verb that writes', () => {
    const onRetry = vi.fn();
    render(episodeRow({ episode: failed, handlers: { onRetry } }).element);

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente E02' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
