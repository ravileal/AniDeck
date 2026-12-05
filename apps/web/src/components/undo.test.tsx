import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemovalToast, REMOVAL_NOTICE_MS, useRemovalWindow } from './undo';
import type { RemovalNotice, RemovalWindow } from './undo';

/**
 * T54 + T85, the shared half: one notice, one window, one sentence — and **nothing to press**.
 *
 * The owner removed the undo from this surface: the toast says what left and stops. The cases here
 * are the behaviour both screens rely on — the item is already gone when the notice appears, the
 * notice carries no control at all, and the window closes itself.
 */

const notice: RemovalNotice = {
  key: '4:2',
  label: 'S04E02 · O título',
  detail: 'Arquivo excluído do disco. O episódio está pronto para baixar de novo.',
};

const Harness = ({ onExpire }: { onExpire: () => void }): React.JSX.Element => {
  const removal: RemovalWindow = useRemovalWindow({ onExpire });
  return (
    <div>
      <button type="button" onClick={() => removal.open(notice)}>
        remove
      </button>
      <p data-testid="pending">{removal.isPending('4:2') ? 'pending' : 'gone'}</p>
      <RemovalToast notice={removal.notice} />
    </div>
  );
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('removal notice (T54/T85)', () => {
  it('names what left, and carries no control at all', () => {
    render(<Harness onExpire={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    expect(screen.getByTestId('pending').textContent).toBe('pending');

    const found = document.querySelector('[data-removal-toast]');
    expect(found).not.toBeNull();
    const toast = found as HTMLElement;
    expect(toast.getAttribute('role')).toBe('status');
    expect(screen.getByText('S04E02 · O título')).toBeTruthy();
    expect(screen.getByText(/Arquivo excluído do disco/)).toBeTruthy();

    // The whole point of T85: no button, no action, no countdown bar inside it.
    expect(toast.querySelectorAll('button').length).toBe(0);
    expect(toast.querySelector('[data-undo-action]')).toBeNull();
    expect(toast.querySelector('.undo-toast-timer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull();
    // The only button on screen is the harness's own.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['remove']);
  });

  it('expires by itself after the window, and says so to the caller', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    render(<Harness onExpire={onExpire} />);

    fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    expect(document.querySelector('[data-removal-toast]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(REMOVAL_NOTICE_MS - 1);
    });
    expect(document.querySelector('[data-removal-toast]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expect(onExpire).toHaveBeenCalledWith(notice);
    expect(screen.getByTestId('pending').textContent).toBe('gone');
  });
});
