import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seriesChips } from '../tvSeriesScreen';
import type { TvFocusApi } from '../useTvFocus';
import { SituationColumn } from './SituationColumn';

/**
 * The single monitor toggle, the removal and the two messages: which stop is painted as focused,
 * which press calls which verb, and that the series' own removal does not exist before the season
 * does. Spec 69.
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
    hint: 'monitora os novos episódios da série',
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

const chip = (name: string): HTMLElement => screen.getByRole('button', { name });

afterEach(cleanup);

describe('<SituationColumn />', () => {
  it('paints exactly one toggle chip, pressed and named Monitorando when on', () => {
    setup();
    expect(screen.getByRole('group', { name: 'Situação da série' }).children).toHaveLength(1);
    const toggle = chip('Monitorando');
    expect({
      pressed: toggle.getAttribute('aria-pressed'),
      label: toggle.getAttribute('aria-label'),
      id: toggle.getAttribute('data-chip-id'),
      active: toggle.getAttribute('data-active'),
      text: toggle.textContent,
    }).toEqual({
      pressed: 'true',
      label: 'Monitorando',
      id: 'situation:monitor',
      active: 'true',
      text: 'Monitorando',
    });
    expect(screen.queryByRole('button', { name: 'Automático' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pausada' })).toBeNull();
  });

  it('paints the same single toggle as Monitorar, not pressed, when off', () => {
    setup({ chips: seriesChips({ monitored: false, autoDownload: false }) });
    expect(screen.getByRole('group', { name: 'Situação da série' }).children).toHaveLength(1);
    const toggle = chip('Monitorar');
    expect({
      pressed: toggle.getAttribute('aria-pressed'),
      label: toggle.getAttribute('aria-label'),
      id: toggle.getAttribute('data-chip-id'),
      active: toggle.getAttribute('data-active'),
      text: toggle.textContent,
    }).toEqual({
      pressed: 'false',
      label: 'Monitorar',
      id: 'situation:monitor',
      active: 'false',
      text: 'Monitorar',
    });
    expect(screen.queryByRole('button', { name: 'Automático' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pausada' })).toBeNull();
  });

  it('focuses on pointer down at index 0 once', () => {
    const handlers = setup();
    fireEvent.pointerDown(chip('Monitorando'));
    expect(handlers.onFocusChip).toHaveBeenCalledTimes(1);
    expect(handlers.onFocusChip).toHaveBeenCalledWith(0);
  });

  it('activates on click at index 0 once', () => {
    const handlers = setup();
    fireEvent.click(chip('Monitorando'));
    expect(handlers.onActivateChip).toHaveBeenCalledTimes(1);
    expect(handlers.onActivateChip).toHaveBeenCalledWith(0);
  });

  it('marks only the focused toggle, and the removal stop separately', () => {
    setup({ ring: ring([[1, 0]]), removeStopFocused: true });
    expect(chip('Monitorando').getAttribute('data-focused')).toBe('true');
    expect(chip('Remover da biblioteca').getAttribute('data-focused')).toBe('true');
  });

  it('does not paint a focused toggle when the screen does not own the ring', () => {
    setup({ ring: ring([[1, 0]]), painted: false });
    expect(chip('Monitorando').getAttribute('data-focused')).toBe('false');
  });
});

describe('<SituationColumn /> — removal and messages', () => {
  it('paints the hint and drops the removal surface before the season lands', () => {
    setup({ hasSeries: false, hint: 'carregando' });
    expect(screen.getByText('carregando')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remover da biblioteca' })).toBeNull();
  });

  it('paints the removal surface after the season lands', () => {
    setup();
    const remove = chip('Remover da biblioteca');
    expect(remove.hasAttribute('data-tv-remove-series')).toBe(true);
    expect({ removing: remove.getAttribute('data-removing'), text: remove.textContent }).toEqual({
      removing: 'false',
      text: 'Remover da biblioteca',
    });
  });

  it('focuses and removes the series on pointer down and click once', () => {
    const handlers = setup();
    const remove = chip('Remover da biblioteca');
    fireEvent.pointerDown(remove);
    fireEvent.click(remove);
    expect(handlers.onFocusRemove).toHaveBeenCalledTimes(1);
    expect(handlers.onRemove).toHaveBeenCalledTimes(1);
  });

  it('says Removendo… while the series’ own removal runs', () => {
    setup({ removingSeries: true });
    const remove = chip('Remover da biblioteca');
    expect(remove.textContent).toBe('Removendo…');
    expect(remove.getAttribute('data-removing')).toBe('true');
  });

  it('speaks twice: the refusal as an alert and the success as a status', () => {
    setup({ notice: 'Não foi possível remover a série.', flash: 'Download cancelado' });
    expect(screen.getByRole('alert').textContent).toBe('Não foi possível remover a série.');
    expect(screen.getByRole('status').textContent).toBe('Download cancelado');
  });
});
