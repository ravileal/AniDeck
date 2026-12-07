import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE_ARM_MS } from '../../components/undo';
import type { TvEpisodeRow } from './row';
import { useRowSubfocus } from './useRowSubfocus';

/**
 * A pergunta do cancelar (`useRowSubfocus`), com o mesmo relógio do delete armado.
 *
 * Antes/durante/depois em cada caminho que abre a pergunta — o press de ponteiro
 * (`pressCancel`) e o `ask` do teclado: abrir não escreve nada, expirar volta a idle sem
 * executar, executar dentro da janela chama o handler uma única vez, e `leave`/unmount
 * derrubam a janela com o timer junto.
 */

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: '4:1',
    code: 'S04E01',
    title: 'Episódio 1',
    controls: ['play', 'cancel'],
    hasFile: false,
    cancelItemId: 'q-1',
    card: {
      kind: 'downloading',
      percent: 42,
      cancelable: true,
      playable: true,
      transfer: { kind: 'moving', percent: 42 },
    },
    ...overrides,
  }) as unknown as TvEpisodeRow;

const setup = () => {
  const onCancel = vi.fn();
  const handlers = {
    onDownload: vi.fn(),
    onCancel,
    onDelete: vi.fn(),
    onMonitor: vi.fn(),
    onInfo: vi.fn(),
    onPlay: vi.fn(),
  };
  const target = row();
  const rows = [target];
  const hook = renderHook(() =>
    useRowSubfocus({
      rows,
      focused: null,
      removalKey: null,
      noticeKey: null,
      rowAt: (index: number) => rows[index],
      episodeRow: 1,
      claim: vi.fn(),
      ...handlers,
    }),
  );
  return { ...hook, onCancel, target };
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useRowSubfocus — a janela da confirmação de cancelar', () => {
  it('pressCancel: pergunta sem escrever, expira em DELETE_ARM_MS e volta a idle sem executar', () => {
    const { result, onCancel, target } = setup();
    // ANTES: nenhuma pergunta, nenhum handler.
    expect(result.current.isConfirming('4:1')).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();

    act(() => result.current.pressCancel(target));
    // DURANTE: a pergunta está aberta e nada foi escrito.
    expect(result.current.isConfirming('4:1')).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);

    act(() => vi.advanceTimersByTime(DELETE_ARM_MS - 1));
    expect(result.current.isConfirming('4:1')).toBe(true);

    act(() => vi.advanceTimersByTime(1));
    // DEPOIS: idle de novo — e o handler nunca correu.
    expect(result.current.isConfirming('4:1')).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('segundo press dentro da janela executa uma vez; answerCancel derruba pergunta e timer', () => {
    const { result, onCancel, target } = setup();

    act(() => result.current.pressCancel(target));
    expect(result.current.isConfirming('4:1')).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();

    act(() => result.current.pressCancel(target));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(target);

    // A tela responde à escrita com answerCancel(): a janela fecha com o timer junto.
    act(() => result.current.answerCancel());
    expect(result.current.isConfirming('4:1')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    act(() => vi.advanceTimersByTime(DELETE_ARM_MS * 2));
    expect(result.current.isConfirming('4:1')).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('teclado: Enter no corner arma a pergunta (ask) com a mesma janela', () => {
    const { result, onCancel } = setup();
    expect(result.current.isConfirming('4:1')).toBe(false);

    act(() => result.current.enter('4:1', 'cancel'));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    // DURANTE: o ask abriu a pergunta e não escreveu.
    expect(result.current.isConfirming('4:1')).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(DELETE_ARM_MS));
    // DEPOIS: expirou sem executar, como no press de ponteiro.
    expect(result.current.isConfirming('4:1')).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('leave derruba a pergunta e o timer; unmount não deixa timer vivo', () => {
    const { result, onCancel, target, unmount } = setup();

    act(() => result.current.pressCancel(target));
    expect(result.current.isConfirming('4:1')).toBe(true);

    act(() => result.current.leave());
    expect(result.current.isConfirming('4:1')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    act(() => vi.advanceTimersByTime(DELETE_ARM_MS * 2));
    expect(onCancel).not.toHaveBeenCalled();

    act(() => result.current.pressCancel(target));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
