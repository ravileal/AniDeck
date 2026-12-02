import { act, cleanup, renderHook, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { SeriesDTO } from '../../../api/types';
import { useStatusFilter } from './useStatusFilter';

/**
 * `?status=` is the filter's only state (T-H2): it is read on arrival, a pill press writes it back,
 * and the counts and the visible list derive from the same array. Only the airing status matters
 * here, so the rows carry just that.
 */
const row = (id: number, airingStatus: SeriesDTO['airingStatus']): SeriesDTO =>
  ({ id, airingStatus }) as SeriesDTO;

const shelf = (): SeriesDTO[] => [
  row(1, 'RELEASING'),
  row(2, 'FINISHED'),
  row(3, 'FINISHED'),
  row(4, 'NOT_YET_RELEASED'),
];

const RouteProbe = (): ReactElement => <div data-testid="route">{useLocation().search}</div>;

const renderFilter = (entry: string, series: SeriesDTO[]) =>
  renderHook(() => useStatusFilter(series), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[entry]}>
        {children}
        <RouteProbe />
      </MemoryRouter>
    ),
  });

const route = (): string | null => screen.getByTestId('route').textContent;

afterEach(cleanup);

describe('useStatusFilter', () => {
  it('reads the filter from the URL and derives the counts and the visible list', () => {
    const { result } = renderFilter('/?status=finished', shelf());

    expect(result.current.value).toBe('finished');
    expect(result.current.counts).toEqual({ all: 4, releasing: 1, finished: 2, announced: 1 });
    expect(result.current.visible.map((item) => item.id)).toEqual([2, 3]);
  });

  it('reads anything it did not publish as "Todas"', () => {
    const { result } = renderFilter('/?status=on-hold', shelf());

    expect(result.current.value).toBe('all');
    expect(result.current.visible).toHaveLength(4);
  });

  it('writes the pill back to the URL and keeps the rail term', () => {
    const { result } = renderFilter('/?q=yagate', shelf());

    act(() => result.current.select('releasing'));

    expect(route()).toBe('?q=yagate&status=releasing');
    expect(result.current.value).toBe('releasing');
    expect(result.current.visible.map((item) => item.id)).toEqual([1]);
  });

  it('goes back to the whole shelf by removing the parameter', () => {
    const { result } = renderFilter('/?status=announced', shelf());

    act(() => result.current.select('all'));

    expect(route()).toBe('');
    expect(result.current.visible).toHaveLength(4);
  });
});
