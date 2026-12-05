import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TvFailureDialog } from './TvFailureDialog';

/**
 * The sofa's failure dialog, walked with the remote (T85).
 *
 * The owner's complaint about the first version was exact: the dialog could be opened and could not
 * be left with a remote. These cases are the whole grammar, asserted as the *sequence of elements
 * that take the focus* — open, walk both buttons, wrap, press, and leave with Voltar.
 */

/** `data-dialog-action` of the element holding the focus, or `null` when it is outside the dialog. */
const focusedAction = (): string | null =>
  document.activeElement?.closest('[data-tv-dialog]') === null
    ? null
    : (document.activeElement?.getAttribute('data-dialog-action') ?? 'outside');

const press = (key: string): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
};

afterEach(() => {
  cleanup();
});

describe('TvFailureDialog', () => {
  it('opens on the first action and walks every button, wrapping (T85)', () => {
    render(
      <TvFailureDialog
        code="S01E03"
        title="Episódio 3"
        reason="no_healthy_peers"
        onRetry={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // The dialog took the focus in the frame it opened: the ring starts on the first action.
    expect(focusedAction()).toBe('retry');
    const walk: Array<string | null> = [focusedAction()];

    press('ArrowRight');
    walk.push(focusedAction());
    press('ArrowRight');
    walk.push(focusedAction());
    press('ArrowLeft');
    walk.push(focusedAction());

    // The listing, in order: retry → close → retry (wrap) → close.
    expect(walk).toEqual(['retry', 'close', 'retry', 'close']);
    expect(document.activeElement?.textContent).toBe('Fechar');
  });

  it('presses the button under the ring with OK, and leaves with Voltar', () => {
    const onRetry = vi.fn();
    const onClose = vi.fn();
    render(
      <TvFailureDialog
        code="S01E03"
        reason="hub_unavailable"
        onRetry={onRetry}
        onClose={onClose}
      />,
    );

    press('Enter');
    expect(onRetry).toHaveBeenCalledTimes(1);

    press('ArrowRight');
    press('Enter');
    expect(onClose).toHaveBeenCalledTimes(1);

    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('offers only Fechar when another attempt cannot fix the failure', () => {
    render(<TvFailureDialog code="S01E04" reason="player_refused" onClose={vi.fn()} />);

    expect(focusedAction()).toBe('close');
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    press('ArrowRight');
    expect(focusedAction()).toBe('close');
  });

  it('prints the api reason, never a generic sentence', () => {
    render(<TvFailureDialog code="S01E03" reason="no_healthy_peers" onClose={vi.fn()} />);

    const body = document.querySelector('[data-failure-reason]');
    expect(body?.textContent).toContain('Nenhum par saudável');
    // An unmapped code is quoted, and an absent one says the server did not say.
    expect(screen.queryByText(/Não foi possível concluir/)).toBeNull();
  });
});
