import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueueItemDTO } from '../../api/types';
import { QueueList } from './QueueList';
import { RowBoundary } from './RowBoundary';

/**
 * One bad row must not blank the queue.
 *
 * React unmounts the tree above a component that throws while rendering, so a malformed DTO used to
 * take the whole list — and the user's way to dismiss or retry the broken row — with it. The
 * boundary keeps the failure to one line: its fallback takes that row's place and the neighbours keep
 * rendering.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const item = (id: string, episode: number): QueueItemDTO => ({
  id,
  seriesId: 2,
  releaseId: 1,
  season: 4,
  episodes: [episode],
  state: 'failed',
  attempts: 0,
  lastError: 'no_healthy_peers',
  createdAt: '2026-11-27T00:00:00.000Z',
  updatedAt: '2026-11-27T01:00:00.000Z',
  series: { id: 2, title: 'Tokyo Revengers' },
  source: null,
  timeline: [],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: id,
  swap: null,
  phase: 'failed',
});

const Boom = (): never => {
  throw new Error('malformed DTO');
};

describe('a row that throws', () => {
  it('is replaced by the fallback and the rows around it keep rendering', () => {
    // React prints the caught error; the point of the spec is that nothing else breaks.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <QueueList
        items={[
          item('11111111-1111-1111-1111-111111111111', 6),
          item('22222222-2222-2222-2222-222222222222', 7),
          item('33333333-3333-3333-3333-333333333333', 8),
        ]}
        failed={false}
        renderRow={(entry) =>
          entry.episodes[0] === 7 ? <Boom /> : <p>{`linha ${entry.episodes[0]}`}</p>
        }
      />,
    );

    // The fallback takes the broken row's place...
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Não foi possível mostrar esta linha')).toBeTruthy();
    expect(screen.getByText(/O restante da lista continua disponível/)).toBeTruthy();
    expect(screen.getByText(/a linha S04E07/)).toBeTruthy();
    expect(screen.queryByText('linha 7')).toBeNull();

    // ...and its neighbours are still on screen, inside the same list.
    expect(screen.getByText('linha 6')).toBeTruthy();
    expect(screen.getByText('linha 8')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Itens da fila' })).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('reports the error to the page log, never to the screen', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onError = vi.fn();

    render(
      <RowBoundary label="S04E07" onError={onError}>
        <Boom />
      </RowBoundary>,
    );

    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0]?.[0] as Error).message).toBe('malformed DTO');
    // The stack never reaches the user: the fallback carries no technical sentence.
    expect(screen.getByRole('alert').textContent).not.toContain('malformed DTO');
    expect(screen.getByRole('alert').textContent).not.toContain('Error');
  });
});
