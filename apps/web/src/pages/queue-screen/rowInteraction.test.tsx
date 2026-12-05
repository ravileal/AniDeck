import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import {
  downloadRef,
  episodeFactory as episode,
  episodeRow,
  queued,
} from '../../test/episodeRowHarness';
import type { RowHandlers } from '../../test/episodeRowHarness';

/**
 * One press, one call, the right payload — and no call at all while the row is locked.
 *
 * The payload matters because the handler is what the page sends: `episode` (the DTO the cell was
 * rendered from, hash included), and the verb that was pressed. A cell that called `onGrab` from the
 * cancel button, or handed a copy of the DTO with a rewritten hash, would still "work" in the app
 * while writing the wrong queue row; these specs hand every handler the same spy set and assert
 * exactly one of them fired, once, with that episode.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(cleanup);

/** The hash the recorded DTO carries: every write on a download-bearing row names that torrent. */
const HASH = '0123456789abcdef0123456789abcdef01234567';

type HandlerName = keyof RowHandlers;

interface Spies {
  handlers: Required<RowHandlers>;
  mocks: Record<HandlerName, ReturnType<typeof vi.fn>>;
  calls: { name: HandlerName; args: unknown[] }[];
  count: (name: HandlerName) => number;
}

const HANDLER_NAMES = [
  'onDetails',
  'onOpenOptions',
  'onRemoveFromQueue',
  'onGrab',
  'onCancel',
  'onRetry',
  'onDeleteFile',
  'onArmDelete',
  'onMonitor',
  'onWatched',
  'onRetryPrepare',
  'onJumpQueue',
] as const satisfies readonly HandlerName[];

const spies = (): Spies => {
  const calls: Spies['calls'] = [];
  const mocks = Object.fromEntries(
    HANDLER_NAMES.map((name) => [
      name,
      vi.fn((...args: unknown[]) => {
        calls.push({ name, args });
      }),
    ]),
  ) as Record<HandlerName, ReturnType<typeof vi.fn>>;
  return {
    handlers: mocks as unknown as Required<RowHandlers>,
    mocks,
    calls,
    count: (name) => calls.filter((call) => call.name === name).length,
  };
};

const renderRow = (
  input: Parameters<typeof episodeRow>[0],
  s: Spies,
): ReturnType<typeof within> => {
  const { container } = render(episodeRow({ ...input, handlers: s.handlers }).element);
  const row = container.querySelector('tr');
  if (row === null) throw new Error('the row did not render');
  return within(row);
};

/** The one call the press earned: its handler, its episode (same object), its hash. */
const expectOnlyCall = (s: Spies, name: keyof RowHandlers, target: EpisodeDTO): void => {
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0]?.name).toBe(name);
  expect(s.calls[0]?.args[0]).toBe(target);
};

describe('a press reaches one handler with the row it was rendered from', () => {
  it('Baixar → onGrab, once', () => {
    const s = spies();
    const row = renderRow({ episode: episode({ status: 'ready' }) }, s);

    fireEvent.click(row.getByRole('button', { name: 'Baixar E02' }));
    expectOnlyCall(s, 'onGrab', s.mocks.onGrab?.mock.calls[0]?.[0] as EpisodeDTO);
    expect(s.calls[0]?.args[0]).toBeInstanceOf(Object);
  });

  it('cancel → onCancel with the hash-bearing DTO', () => {
    const s = spies();
    const target = episode({ status: 'downloading', download: downloadRef() });
    const row = renderRow({ episode: target }, s);

    fireEvent.click(row.getByRole('button', { name: 'Cancelar o download de E02' }));
    expectOnlyCall(s, 'onCancel', target);
    expect(target.download?.infoHash).toBe(HASH);
  });

  it('jump → onJumpQueue, not the cancel it sits beside', () => {
    const s = spies();
    const target = episode({ status: 'downloading', download: downloadRef({ phase: 'queued' }) });
    const row = renderRow({ episode: target, transfer: queued() }, s);

    fireEvent.click(row.getByRole('button', { name: 'Furar fila de E02' }));
    expectOnlyCall(s, 'onJumpQueue', target);
    expect(target.download?.infoHash).toBe(HASH);
    expect(s.count('onRemoveFromQueue')).toBe(0);
  });

  it('remove from queue → onRemoveFromQueue, not the picker', () => {
    const s = spies();
    const target = episode({ status: 'downloading', download: downloadRef({ phase: 'queued' }) });
    const row = renderRow({ episode: target, transfer: queued() }, s);

    fireEvent.click(row.getByRole('button', { name: 'Remover da fila de E02' }));
    expectOnlyCall(s, 'onRemoveFromQueue', target);
    expect(s.count('onOpenOptions')).toBe(0);
  });

  it('retry → onRetry, and the preparation retry is not the one used', () => {
    const s = spies();
    const target = episode({
      status: 'failed',
      download: downloadRef({ state: 'failed', phase: 'failed' }),
    });
    const row = renderRow({ episode: target }, s);

    fireEvent.click(row.getByRole('button', { name: 'Tentar novamente E02' }));
    expectOnlyCall(s, 'onRetry', target);
    expect(target.download?.infoHash).toBe(HASH);
    expect(s.count('onRetryPrepare')).toBe(0);
  });

  it('a preparation failure retries the player, never the download', () => {
    const s = spies();
    const target = episode({
      status: 'imported',
      hasFile: true,
      playback: { state: 'player_unavailable', reason: 'player_refused' },
    });
    const row = renderRow({ episode: target }, s);

    fireEvent.click(row.getByRole('button', { name: 'Tentar novamente E02' }));
    expectOnlyCall(s, 'onRetryPrepare', target);
    expect(s.count('onRetry')).toBe(0);
  });

  it('the status badge opens the details with the same DTO', () => {
    const s = spies();
    const target = episode({ status: 'downloading', download: downloadRef() });
    const row = renderRow({ episode: target }, s);

    fireEvent.click(row.getByRole('button', { name: 'Detalhes do download de E02' }));
    expectOnlyCall(s, 'onDetails', target);
  });

  it('the picker names the options, with the DTO', () => {
    const s = spies();
    const target = episode({ status: 'ready' });
    const row = renderRow({ episode: target }, s);

    fireEvent.click(row.getByRole('button', { name: 'Opções de download de E02' }));
    expectOnlyCall(s, 'onOpenOptions', target);
  });

  it('watched and monitor send the flipped value, not the current one', () => {
    const s = spies();
    const target = episode({ status: 'ready' });
    const row = renderRow({ episode: target }, s);

    fireEvent.click(row.getByRole('button', { name: 'Marcar E02 como assistido' }));
    expect(s.mocks.onWatched).toHaveBeenCalledTimes(1);
    expect(s.mocks.onWatched?.mock.calls[0]?.[0]).toBe(target);
    expect(s.mocks.onWatched?.mock.calls[0]?.[1]).toBe(true);

    fireEvent.click(row.getByRole('button', { name: 'Não monitorar E02' }));
    expect(s.mocks.onMonitor).toHaveBeenCalledTimes(1);
    expect(s.mocks.onMonitor?.mock.calls[0]?.[1]).toBe(false);
  });
});

describe('a locked row answers nothing', () => {
  it('another row writing disables every state verb and the press is a no-op', () => {
    const s = spies();
    const row = renderRow(
      { episode: episode({ status: 'downloading', download: downloadRef() }), busyKey: '1:9' },
      s,
    );

    for (const name of [
      'Cancelar o download de E02',
      'Opções de download de E02',
      'Marcar E02 como assistido',
    ]) {
      const control = row.getByRole('button', { name });
      expect(control).toHaveProperty('disabled', true);
      fireEvent.click(control);
    }
    expect(s.calls).toHaveLength(0);
  });

  it('a locked waiting row cannot remove itself from the queue either', () => {
    const s = spies();
    const row = renderRow(
      {
        episode: episode({ status: 'downloading', download: downloadRef({ phase: 'queued' }) }),
        transfer: queued(),
        busyKey: '1:9',
      },
      s,
    );

    const remove = row.getByRole('button', { name: 'Remover da fila de E02' });
    expect(remove).toHaveProperty('disabled', true);
    fireEvent.click(remove);
    expect(s.calls).toHaveLength(0);
  });
});
