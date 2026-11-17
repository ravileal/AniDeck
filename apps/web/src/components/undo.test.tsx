import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UndoToast, UNDO_WINDOW_MS, useUndoWindow } from './undo';
import type { UndoNotice, UndoWindow } from './undo';

/**
 * T54, the shared half: one toast, one window, one sentence about what the undo can restore.
 *
 * The cases are the behaviour both screens rely on — an item is already gone when the toast appears,
 * the button runs the caller's undo, a refusal is spoken in the toast, and the window closes itself.
 */

const notice: UndoNotice = {
  key: '4:2',
  label: 'S04E02 · O título',
  detail: 'o arquivo não volta do disco; desfazer baixa o episódio de novo',
};

const Harness = ({
  onUndo,
  onExpire,
}: {
  onUndo: () => Promise<void>;
  onExpire: () => void;
}): React.JSX.Element => {
  const undo: UndoWindow = useUndoWindow({ onUndo, onExpire });
  return (
    <div>
      <button type="button" onClick={() => undo.open(notice)}>
        remove
      </button>
      <p data-testid="pending">{undo.isPending('4:2') ? 'pending' : 'gone'}</p>
      <UndoToast notice={undo.notice} phase={undo.phase} error={undo.error} onUndo={undo.undo} />
    </div>
  );
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('undo window (T54)', () => {
  it('opens after the removal, names what left and can be undone with one press', async () => {
    const onUndo = vi.fn(async () => undefined);
    const onExpire = vi.fn();
    render(<Harness onUndo={onUndo} onExpire={onExpire} />);

    fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    expect(screen.getByTestId('pending').textContent).toBe('pending');

    const toast = document.querySelector('[data-undo-toast]');
    expect(toast).not.toBeNull();
    expect(toast?.getAttribute('role')).toBe('status');
    expect(screen.getByText('S04E02 · O título')).toBeTruthy();
    // The truth, in the toast: the file is gone from the disk, so the undo downloads it again.
    expect(screen.getByText(/desfazer baixa o episódio de novo/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    await act(async () => undefined);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledWith(notice);
    // Undone: the window is closed and the item is no longer pending.
    expect(document.querySelector('[data-undo-toast]')).toBeNull();
    expect(screen.getByTestId('pending').textContent).toBe('gone');
  });

  it('expires by itself after the window, and says so to the caller', () => {
    vi.useFakeTimers();
    const onUndo = vi.fn(async () => undefined);
    const onExpire = vi.fn();
    render(<Harness onUndo={onUndo} onExpire={onExpire} />);

    fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    expect(document.querySelector('[data-undo-toast]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS - 1);
    });
    expect(document.querySelector('[data-undo-toast]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector('[data-undo-toast]')).toBeNull();
    expect(onExpire).toHaveBeenCalledWith(notice);
    expect(onUndo).not.toHaveBeenCalled();
    expect(screen.getByTestId('pending').textContent).toBe('gone');
  });

  it('speaks a refusal in the toast and offers the retry instead of pretending', async () => {
    const onUndo = vi.fn(async () => {
      throw new Error('nenhum release disponível');
    });
    render(<Harness onUndo={onUndo} onExpire={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    await act(async () => undefined);

    expect(screen.getByText('nenhum release disponível')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
    // A failed undo is still an open window: the viewer can try again while it lasts.
    expect(document.querySelector('[data-undo-toast]')).not.toBeNull();
  });

  it('shows the countdown bar with the window itself as its duration', () => {
    render(<Harness onUndo={async () => undefined} onExpire={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    const timer = document.querySelector<HTMLElement>('.undo-toast-timer');
    expect(timer?.style.animationDuration).toBe(`${UNDO_WINDOW_MS}ms`);
  });
});
