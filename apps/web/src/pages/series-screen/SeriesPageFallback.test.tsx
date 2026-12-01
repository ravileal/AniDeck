import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { SeriesPageFallback } from './SeriesPageFallback';
import type { SeriesPageFallbackView } from './seriesView';

/**
 * The four layouts of a screen that has no series yet (T7.3).
 *
 * The invalid id and the vanished series differ only in the sentence, so they share one component
 * and one back link — and the retry button of a failed read is the only control on the error one.
 */
const failure = new ApiError(500, 'internal_error', 'O servidor falhou');

const renderFallback = (
  view: SeriesPageFallbackView,
  onRetry = vi.fn(),
): ReturnType<typeof vi.fn> => {
  render(
    <MemoryRouter>
      <SeriesPageFallback view={view} onRetry={onRetry} />
    </MemoryRouter>,
  );
  return onRetry;
};

afterEach(() => cleanup());

describe('SeriesPageFallback', () => {
  it('explains an id that is not a number', () => {
    renderFallback({ kind: 'invalid' });

    expect(screen.getByText('Série não encontrada')).toBeTruthy();
    expect(screen.getByText('O identificador na URL não é válido.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voltar para a biblioteca' })).toBeTruthy();
  });

  it('paints the skeleton while the first read is on the wire', () => {
    renderFallback({ kind: 'loading' });

    expect(screen.getByRole('status', { name: 'Carregando série' })).toBeTruthy();
    expect(screen.queryByText('Série não encontrada')).toBeNull();
  });

  it('prints the api message and retries the read', () => {
    const onRetry = renderFallback({ kind: 'error', error: failure });

    expect(screen.getByText('Não foi possível carregar a série')).toBeTruthy();
    expect(screen.getByText('O servidor falhou')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('says a series may have been removed from the library', () => {
    renderFallback({ kind: 'missing' });

    expect(screen.getByText('Ela pode ter sido removida da biblioteca.')).toBeTruthy();
  });
});
