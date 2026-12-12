import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { TvRailSearch } from './TvRailSearch';
import { TvSearchProvider } from '../tvSearch';
import { TvStageProvider } from '../tvStageProvider';

/**
 * The field's own remote (run anime-tracker-ui-v6, defects 8 and 9).
 *
 * Three focuses share one row — the arrow, the input and «Limpar» — so the arrows must be a path,
 * never a dead end. Each case measures ANTES / DURANTE / DEPOIS with the negative that matters:
 * the focus did not jump somewhere else, and the term did not move on its own.
 */

const field = (): HTMLInputElement => screen.getByRole('searchbox') as HTMLInputElement;
const back = (): HTMLButtonElement =>
  screen.getByRole('button', { name: 'Voltar ao menu' }) as HTMLButtonElement;
const clear = (): HTMLButtonElement =>
  screen.getByRole('button', { name: 'Limpar busca' }) as HTMLButtonElement;

const type = (value: string): void => {
  fireEvent.change(field(), { target: { value } });
};

const renderField = (): void => {
  render(
    <MemoryRouter initialEntries={['/tv']}>
      <TvStageProvider>
        <TvSearchProvider>
          <TvRailSearch autoFocus onAutoFocus={() => undefined} onBack={() => undefined} />
        </TvSearchProvider>
      </TvStageProvider>
    </MemoryRouter>,
  );
};

afterEach(cleanup);

describe('the way back from the arrow (defect 8)', () => {
  it('→ from the back arrow returns to the field instead of standing still', () => {
    renderField();
    type('ble');

    // ANTES: the arrow has the focus, the field does not.
    back().focus();
    expect(document.activeElement).toBe(back());
    expect(document.activeElement).not.toBe(field());

    // DURANTE: → is the way back to the text.
    fireEvent.keyDown(back(), { key: 'ArrowRight' });

    // DEPOIS: the caret is in the field, the arrow lost the focus and the term survived.
    expect(document.activeElement).toBe(field());
    expect(document.activeElement).not.toBe(back());
    expect(field().value).toBe('ble');
    // NEGATIVO: it did not land on «Limpar» (the arrow's right neighbour is the text, not the ×).
    expect(document.activeElement).not.toBe(clear());
  });
});

describe('the ring reaches «Limpar» (defect 9)', () => {
  it('→ at the end of the text focuses the ×, and ← comes back to the text', () => {
    renderField();
    type('ble');
    field().focus();
    field().setSelectionRange(3, 3);

    // DURANTE: at the end of the text → has nowhere to move the caret, so it is the way to the ×.
    fireEvent.keyDown(field(), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(clear());
    expect(document.activeElement).not.toBe(field());

    // DEPOIS: ← from the × gives the caret back, at the end of the same term.
    fireEvent.keyDown(clear(), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('ble');
    expect(field().selectionStart).toBe(3);
    expect(document.activeElement).not.toBe(clear());
  });

  it('→ in the middle of the text stays in the text (the caret still has somewhere to go)', () => {
    renderField();
    type('ble');
    field().focus();
    field().setSelectionRange(1, 1);

    fireEvent.keyDown(field(), { key: 'ArrowRight' });

    // NEGATIVO: the × never steals a press that belongs to the caret.
    expect(document.activeElement).toBe(field());
    expect(document.activeElement).not.toBe(clear());
  });

  it('OK on the × clears the term and leaves the caret in the field', () => {
    renderField();
    type('ble');
    clear().focus();

    // ANTES: a standing term and the × with the focus.
    expect(field().value).toBe('ble');
    expect(document.activeElement).toBe(clear());

    // DURANTE: OK is Enter on the focused control.
    fireEvent.keyDown(clear(), { key: 'Enter' });

    // DEPOIS: the term is gone, the × is gone with it, and the viewer is typing again.
    expect(field().value).toBe('');
    expect(screen.queryByRole('button', { name: 'Limpar busca' })).toBeNull();
    expect(document.activeElement).toBe(field());
  });
});
