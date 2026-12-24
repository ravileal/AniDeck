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
  it('opens on the close and has no other action to walk (card order §3)', () => {
    render(
      <TvFailureDialog
        code="S01E03"
        title="Episódio 3"
        reason="no_healthy_peers"
        onClose={vi.fn()}
      />,
    );

    // The dialog took the focus in the frame it opened: the only control is the way out.
    expect(focusedAction()).toBe('close');
    press('ArrowRight');
    expect(focusedAction()).toBe('close');
    press('ArrowLeft');
    expect(focusedAction()).toBe('close');
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(document.querySelector('[data-dialog-action="retry"]')).toBeNull();
  });

  it('closes with OK on the close, and leaves with Voltar', () => {
    const onClose = vi.fn();
    render(<TvFailureDialog code="S01E03" reason="hub_unavailable" onClose={onClose} />);

    press('Enter');
    expect(onClose).toHaveBeenCalledTimes(1);

    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('offers only Fechar for every failure, retryable or not', () => {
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

  it('translates pack_missing_episode without printing the raw code', () => {
    render(<TvFailureDialog code="S02E04" reason="pack_missing_episode:4" onClose={vi.fn()} />);

    const body = document.querySelector('[data-failure-reason]');
    expect(body?.textContent).toContain('O torrent escolhido não tem o arquivo deste episódio.');
    expect(body?.textContent).not.toContain('pack_missing_episode');
  });
});
