import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EpisodeFailureModal } from './EpisodeFailureModal';

/**
 * The desktop failure modal (T85, card order §3): the api's reason and a way out, nothing else.
 *
 * The dialog exists to explain why the download failed. The attempt that can change the outcome is
 * the row's own `Tentar novamente`; the dialog must not carry a second one, and the keyboard must
 * land on the close because closing is the only thing there is to do here.
 */

const modal = (overrides: Partial<ComponentProps<typeof EpisodeFailureModal>> = {}) => (
  <EpisodeFailureModal
    open
    code="S01E04"
    title="Aquele encontro"
    reason="no_healthy_peers"
    onClose={vi.fn()}
    {...overrides}
  />
);

afterEach(cleanup);

describe('EpisodeFailureModal', () => {
  it('explains the reason and offers no retry of its own', () => {
    render(modal());

    const dialog = screen.getByRole('dialog', { name: 'Falha em S01E04' });
    expect(dialog.textContent).toContain('Nenhum par saudável apareceu para este torrent');
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(document.querySelector('[data-failure-retry]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fechar o aviso de falha' })).toBeTruthy();
  });

  it('lands the focus on the close: closing is the only action the dialog has', async () => {
    render(modal());

    const close = screen.getByRole('button', { name: 'Fechar' });
    await waitFor(() => expect(document.activeElement).toBe(close));
  });

  it('keeps Fechar, the ✕ and Escape as ways out', () => {
    const onClose = vi.fn();
    render(modal({ onClose }));

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Fechar o aviso de falha' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('quotes a reason it does not know and still offers only the close', () => {
    render(modal({ reason: 'quota_exceeded' }));

    expect(screen.getByText('O servidor informou “quota_exceeded”.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(document.querySelector('[data-failure-code]')?.getAttribute('data-failure-code')).toBe(
      'quota_exceeded',
    );
  });

  it('says the api sent nothing, rather than inventing a cause', () => {
    render(modal({ reason: null }));

    expect(screen.getByText('O servidor não informou o motivo da falha.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(document.querySelector('[data-failure-code]')?.getAttribute('data-failure-code')).toBe(
      'none',
    );
  });
});
