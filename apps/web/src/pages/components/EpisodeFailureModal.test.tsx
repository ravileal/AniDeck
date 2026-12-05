import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EpisodeFailureModal } from './EpisodeFailureModal';

/**
 * The desktop failure modal (T85): the api's reason, and the action its own sentence promises.
 *
 * The defect these specs pin: the modal told the reader that `Tentar novamente` would ask for the
 * episode again while offering no such button — the explanation closed over the only verb that
 * could change the outcome. The dialog therefore carries the row's retry as its primary action, has
 * it focused on open, and keeps both ways out (`✕` and `Fechar`) working.
 */

const modal = (overrides: Partial<ComponentProps<typeof EpisodeFailureModal>> = {}) => (
  <EpisodeFailureModal
    open
    code="S01E04"
    title="Aquele encontro"
    reason="no_healthy_peers"
    onRetry={vi.fn()}
    onClose={vi.fn()}
    {...overrides}
  />
);

afterEach(cleanup);

describe('EpisodeFailureModal', () => {
  it('offers the retry its sentence names, and the dialog is named by the code', () => {
    render(modal());

    const dialog = screen.getByRole('dialog', { name: 'Falha em S01E04' });
    expect(within(dialog).getByRole('button', { name: 'Tentar novamente' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Fechar' })).toBeTruthy();
    expect(dialog.textContent).toContain(
      'Tentar novamente pede o episódio outra vez; se o motivo continuar, ele volta aqui.',
    );
  });

  it('lands the focus on the retry: it is the action, the close is the way out', async () => {
    render(modal());

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tentar novamente' })),
    );
  });

  it('runs the retry exactly once per press', () => {
    const onRetry = vi.fn();
    render(modal({ onRetry }));

    const retry = screen.getByRole('button', { name: 'Tentar novamente' });
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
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

  it('quotes a reason it does not know and still offers the retry', () => {
    render(modal({ reason: 'quota_exceeded' }));

    expect(screen.getByText('O servidor informou “quota_exceeded”.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeTruthy();
    expect(document.querySelector('[data-failure-code]')?.getAttribute('data-failure-code')).toBe(
      'quota_exceeded',
    );
  });

  it('says the api sent nothing, rather than inventing a cause', () => {
    render(modal({ reason: null }));

    expect(screen.getByText('O servidor não informou o motivo da falha.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeTruthy();
    expect(document.querySelector('[data-failure-code]')?.getAttribute('data-failure-code')).toBe(
      'none',
    );
  });

  it('draws no retry when the row has no such verb', () => {
    render(modal({ onRetry: undefined }));

    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeTruthy();
  });
});
