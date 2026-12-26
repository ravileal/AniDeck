import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TvEpisodeRow } from './row';
import { EPISODE_ROW } from '../tvSeriesScreen';
import { useRowSubfocus } from './useRowSubfocus';

const row = (overrides: Partial<TvEpisodeRow> = {}): TvEpisodeRow =>
  ({
    key: '4:9',
    code: 'S04E09',
    title: 'Episódio 9',
    season: 4,
    number: 9,
    episodeId: 9,
    hasFile: false,
    cancelItemId: 123,
    controls: ['cancel'],
    removal: null,
    progress: null,
    card: {
      kind: 'downloading',
      percent: 0,
      playable: false,
      cancelable: true,
      transfer: { kind: 'direct', percent: 0, sampleCount: 1 },
    },
    ...overrides,
  }) as unknown as TvEpisodeRow;

const keyboard = (key: string): void => {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
};

describe('useRowSubfocus — teclado só age no subfoco do EP focado (spec 76 P1)', () => {
  it('Enter ignora a confirmação escondida de um EP não focado e a descarta', () => {
    const rows = [
      row(),
      row({
        key: '4:10',
        code: 'S04E10',
        number: 10,
        episodeId: 10,
        cancelItemId: null,
        controls: ['download'],
        card: {
          kind: 'missing',
        },
      }),
    ];
    const onCancel = vi.fn();
    const hook = renderHook(() =>
      useRowSubfocus({
        rows,
        focused: { row: EPISODE_ROW, index: 1 },
        removalKey: null,
        noticeKey: null,
        rowAt: (index: number) => rows[index],
        episodeRow: EPISODE_ROW,
        claim: vi.fn(),
        onDownload: vi.fn(),
        onCancel,
        onDelete: vi.fn(),
        onMonitor: vi.fn(),
        onInfo: vi.fn(),
        onPlay: vi.fn(),
      }),
    );

    act(() => hook.result.current.pressCancel(rows[0]!));
    expect(hook.result.current.isConfirming('4:9')).toBe(true);

    keyboard('Enter');

    expect(onCancel).not.toHaveBeenCalled();
    expect(hook.result.current.isConfirming('4:9')).toBe(false);
    expect(hook.result.current.current()).toBeNull();
  });

  it('ArrowRight entra no canto do EP focado, não no canto escondido do EP não focado', () => {
    const rows = [
      row(),
      row({
        key: '4:10',
        code: 'S04E10',
        number: 10,
        episodeId: 10,
        cancelItemId: null,
        controls: ['download'],
        card: {
          kind: 'missing',
        },
      }),
    ];
    const hook = renderHook(() =>
      useRowSubfocus({
        rows,
        focused: { row: EPISODE_ROW, index: 1 },
        removalKey: null,
        noticeKey: null,
        rowAt: (index: number) => rows[index],
        episodeRow: EPISODE_ROW,
        claim: vi.fn(),
        onDownload: vi.fn(),
        onCancel: vi.fn(),
        onDelete: vi.fn(),
        onMonitor: vi.fn(),
        onInfo: vi.fn(),
        onPlay: vi.fn(),
      }),
    );

    act(() => hook.result.current.pressCancel(rows[0]!));
    expect(hook.result.current.isConfirming('4:9')).toBe(true);

    keyboard('ArrowRight');

    expect(hook.result.current.current()).toEqual({ key: '4:10', verb: 'download' });
    expect(hook.result.current.isConfirming('4:9')).toBe(false);
  });

  it('Enter continua executando o subfoco do próprio EP focado', () => {
    const rows = [row()];
    const onCancel = vi.fn();
    const hook = renderHook(() =>
      useRowSubfocus({
        rows,
        focused: { row: EPISODE_ROW, index: 0 },
        removalKey: null,
        noticeKey: null,
        rowAt: (index: number) => rows[index],
        episodeRow: EPISODE_ROW,
        claim: vi.fn(),
        onDownload: vi.fn(),
        onCancel,
        onDelete: vi.fn(),
        onMonitor: vi.fn(),
        onInfo: vi.fn(),
        onPlay: vi.fn(),
      }),
    );

    act(() => hook.result.current.pressCancel(rows[0]!));
    keyboard('Enter');

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(rows[0]);
  });

  it('current() devolve null para o subfoco escondido e mantém o visível (spec 76 P2)', () => {
    const rows = [
      row(),
      row({
        key: '4:10',
        code: 'S04E10',
        number: 10,
        episodeId: 10,
        cancelItemId: null,
        controls: ['download'],
        card: {
          kind: 'missing',
        },
      }),
    ];
    const hook = renderHook(() =>
      useRowSubfocus({
        rows,
        focused: { row: EPISODE_ROW, index: 1 },
        removalKey: null,
        noticeKey: null,
        rowAt: (index: number) => rows[index],
        episodeRow: EPISODE_ROW,
        claim: vi.fn(),
        onDownload: vi.fn(),
        onCancel: vi.fn(),
        onDelete: vi.fn(),
        onMonitor: vi.fn(),
        onInfo: vi.fn(),
        onPlay: vi.fn(),
      }),
    );

    act(() => hook.result.current.pressCancel(rows[0]!));
    // A pergunta continua visível no botão da linha não focada (UX de ponteiro preservada),
    // mas leitores de teclado/voltar não podem enxergar esse estado escondido.
    expect(hook.result.current.isConfirming('4:9')).toBe(true);
    expect(hook.result.current.current()).toBeNull();

    keyboard('ArrowRight');
    expect(hook.result.current.current()).toEqual({ key: '4:10', verb: 'download' });
  });
});
