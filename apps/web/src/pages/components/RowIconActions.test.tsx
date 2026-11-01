import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RowIconActions } from './RowIconActions';

afterEach(cleanup);

describe('RowIconActions', () => {
  it('draws icon-only buttons whose accessible name is the full sentence', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <RowIconActions
        onEdit={onEdit}
        onDelete={onDelete}
        editLabel="Editar PT-BR"
        deleteLabel="Remover PT-BR"
      />,
    );

    const edit = screen.getByRole('button', { name: 'Editar PT-BR' });
    expect(edit.textContent).toBe('');
    fireEvent.click(edit);
    expect(onEdit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Remover PT-BR' }));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('asks for a confirmation that deletes on the second click and can be cancelled', () => {
    const onDelete = vi.fn();
    render(
      <RowIconActions onDelete={onDelete} deleteLabel="Remover faixa 10+" cancelLabel="Cancelar" />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remover faixa 10+' }));
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remover faixa 10+' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remover faixa 10+' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('deletes immediately when confirmation is off and hides a pencil with nothing to do', () => {
    const onDelete = vi.fn();
    render(<RowIconActions onDelete={onDelete} confirmDelete={false} deleteLabel="Remover X" />);

    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remover X' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
