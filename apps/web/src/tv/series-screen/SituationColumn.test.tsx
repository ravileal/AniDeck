import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seriesChips } from '../tvSeriesScreen';
import type { TvFocusApi } from '../useTvFocus';
import { SituationColumn } from './SituationColumn';

/**
 * The chips, the removal and the two messages: which stop is painted as focused, which press calls
 * which verb, and that the series' own removal does not exist before the season does.
 */

const ring = (focused: ReadonlyArray<readonly [number, number]> = []): TvFocusApi =>
  ({
    isFocused: (row: number, index: number) =>
      focused.some(([atRow, atIndex]) => atRow === row && atIndex === index),
    registerCard: () => () => undefined,
  }) as unknown as TvFocusApi;

const setup = (overrides: Partial<Parameters<typeof SituationColumn>[0]> = {}) => {
  const handlers = {
    onFocusChip: vi.fn(),
    onActivateChip: vi.fn(),
    onFocusRemove: vi.fn(),
    onRemove: vi.fn(),
  };
  const props = {
    chips: seriesChips({ monitored: true, autoDownload: true }),
    ring: ring(),
    hint: 'escolha uma situação para o tracker',
    hasSeries: true,
    painted: true,
    removeStopFocused: false,
    removingSeries: false,
    notice: null,
    flash: null,
    ...handlers,
    ...overrides,
  };
  render(<SituationColumn {...props} />);
  return handlers;
};

afterEach(cleanup);

describe('<SituationColumn />', () => {
  it('paints one pressable chip per situation, with the active one pressed', () => {
    setup();
    const chips = screen.getByRole('group', { name: 'Situação da série' });
    expect(chips.children).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Automático' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('button', { name: 'Pausada' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.getByRole('button', { name: 'Monitorando' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('focuses on press down and activates on click, each with its own index', () => {
    const handlers = setup();
    const monitoring = screen.getByRole('button', { name: 'Monitorando' });
    fireEvent.pointerDown(monitoring);
    fireEvent.click(monitoring);
    expect(handlers.onFocusChip).toHaveBeenCalledWith(1);
    expect(handlers.onActivateChip).toHaveBeenCalledWith(1);
  });

  it('marks only the focused stop, and the removal stop separately', () => {
    setup({ ring: ring([[1, 1]]), removeStopFocused: true });
    expect(screen.getByRole('button', { name: 'Monitorando' }).getAttribute('data-focused')).toBe(
      'true',
    );
    expect(
      screen.getByRole('button', { name: 'Remover da biblioteca' }).getAttribute('data-focused'),
    ).toBe('true');
  });

  it('paints the hint and drops the removal surface before the season lands', () => {
    setup({ hasSeries: false, hint: 'carregando' });
    expect(screen.getByText('carregando')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remover da biblioteca' })).toBeNull();
  });

  it('says Removendo… while the series’ own removal runs', () => {
    setup({ removingSeries: true });
    const remove = screen.getByRole('button', { name: 'Remover da biblioteca' });
    expect(remove.textContent).toBe('Removendo…');
    expect(remove.getAttribute('data-removing')).toBe('true');
  });

  it('speaks twice: the refusal as an alert and the success as a status', () => {
    setup({ notice: 'Não foi possível remover a série.', flash: 'Download cancelado' });
    expect(screen.getByRole('alert').textContent).toBe('Não foi possível remover a série.');
    expect(screen.getByRole('status').textContent).toBe('Download cancelado');
  });
});
