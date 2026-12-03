import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SeriesDTO } from '../../../api/types';
import { LibraryShelf } from './LibraryShelf';
import type { StatusFilter } from './useStatusFilter';

/**
 * T-H7 — the shelf gets its own title.
 *
 * "Sua estante" is a second section heading, followed by the whole-shelf count in secondary text,
 * and the four status pills sit at the end of that same row instead of floating above the grid.
 * jsdom has no layout, so the assertions are structural: the title block and the pill group are
 * direct children of one row element, with the pills pushed to the end.
 */

const series = (id: number): SeriesDTO => ({
  id,
  anilistId: 100_000 + id,
  malId: null,
  titleRomaji: `Série ${id}`,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
});

const filterOf = (all: number): StatusFilter => ({
  value: 'all',
  counts: { all, releasing: 0, finished: 0, announced: 0 },
  visible: Array.from({ length: all }, (_, index) => series(index + 1)),
  select: vi.fn(),
});

const renderShelf = (filter: StatusFilter): ReturnType<typeof render> =>
  render(
    <LibraryShelf
      filter={filter}
      layout="list"
      loading={false}
      error={null}
      onRetry={vi.fn()}
      renderSeries={(item): ReactElement => <div>{item.titleRomaji}</div>}
    />,
  );

afterEach(cleanup);

describe('LibraryShelf — the titled section (T-H7)', () => {
  it('titles the shelf and prints the whole-shelf total beside it', () => {
    const { container } = renderShelf(filterOf(14));

    const heading = screen.getByRole('heading', { name: 'Sua estante', level: 2 });
    const headingBlock = container.querySelector<HTMLElement>('.library-shelf-heading');

    expect(heading).toBeTruthy();
    expect(headingBlock).not.toBeNull();
    expect(within(headingBlock as HTMLElement).getByText('14 séries')).toBeTruthy();
  });

  it('states the section type scale and the 28px pill', () => {
    renderShelf(filterOf(14));

    const heading = screen.getByRole('heading', { name: 'Sua estante', level: 2 });
    expect(heading.style.fontSize).toBe('18px');
    expect(heading.style.fontWeight).toBe('700');
    expect(screen.getByRole('button', { name: /Todas/ }).style.height).toBe('28px');
  });

  it('agrees with a one-series shelf: 1 série', () => {
    renderShelf(filterOf(1));

    expect(screen.getByText('1 série')).toBeTruthy();
  });

  it('keeps the four pills on the title row, pushed to its end', () => {
    const { container } = renderShelf(filterOf(14));

    const head = container.querySelector<HTMLElement>('.library-shelf-head');
    const headingBlock = container.querySelector<HTMLElement>('.library-shelf-heading');
    const filtersWrap = container.querySelector<HTMLElement>('.library-shelf-filters');
    const pills = screen.getByRole('group', { name: 'Filtrar a biblioteca' });

    expect(head).not.toBeNull();
    expect(head?.firstElementChild).toBe(headingBlock);
    expect(filtersWrap?.parentElement).toBe(head);
    expect(filtersWrap?.firstElementChild).toBe(pills);
    expect(filtersWrap?.style.marginLeft).toBe('auto');
    // Both blocks are children of the same flex row: the title block and the pills never stack.
    expect(headingBlock?.parentElement).toBe(head);
  });

  it('still lists every pill and the filtered-empty state on the same shelf', () => {
    renderShelf({ ...filterOf(14), value: 'finished', visible: [] });

    expect(screen.getByRole('button', { name: /Finalizadas/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByText('Nenhuma série finalizada')).toBeTruthy();
  });
});
