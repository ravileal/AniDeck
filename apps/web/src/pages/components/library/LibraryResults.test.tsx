import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import type { SeriesDTO } from '../../../api/types';
import { LibraryResults } from './LibraryResults';

/**
 * T-H5 acceptance for the library grid.
 *
 * The column count is the kit's, never the page's: `ItemGrid` in the `adaptive` layout measures its
 * own container and derives the count from `--ui-item-grid-min`. These specs therefore hand the kit
 * a measured width (1440 and 1280 minus the collapsed rail and the page padding) and assert the
 * count it reaches and the minimum it writes, instead of reading a browser's pixels.
 */

const series = (id: number, title: string): SeriesDTO => ({
  id,
  anilistId: 100_000 + id,
  malId: null,
  titleRomaji: title,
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

const library = [series(1, 'Yagate Kimi ni Naru'), series(2, 'Bleach')];

const renderResults = (
  overrides: Partial<Parameters<typeof LibraryResults>[0]> = {},
): ReturnType<typeof render> =>
  render(
    <LibraryResults
      series={library}
      layout="grid"
      loading={false}
      error={null}
      onRetry={vi.fn()}
      renderSeries={(item): ReactElement => <div>{item.titleRomaji}</div>}
      {...overrides}
    />,
  );

/**
 * jsdom reports every box as 0×0 and ships no `ResizeObserver`, so the kit would never measure the
 * grid. This stub answers the one question the column math asks — the container's width — and fires
 * the observer callback as soon as the grid subscribes, which is what a real resize does.
 */
const stubMeasuredWidth = (width: number): void => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(): void {
        this.callback([], this as unknown as ResizeObserver);
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );

  const rect = (measured: number): DOMRect =>
    ({
      width: measured,
      height: 0,
      top: 0,
      left: 0,
      right: measured,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ): DOMRect {
    return rect(this.tagName === 'UL' ? width : 0);
  });
};

/** The content width a viewport leaves: the page's own measure minus the rail and the padding. */
const contentWidthAt = (viewport: number): number => viewport - 64 - 2 * 24;

const gridOf = (container: HTMLElement): HTMLElement => {
  const grid = container.querySelector<HTMLElement>('.ui-item-grid');
  if (grid === null) throw new Error('no grid rendered');
  return grid;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('LibraryResults grid', () => {
  it('lets the kit resolve the columns from its minimum width instead of a fixed count', () => {
    stubMeasuredWidth(contentWidthAt(1440));
    const { container } = renderResults();

    const grid = gridOf(container);
    expect(grid.classList.contains('ui-item-grid--adaptive')).toBe(true);
    // The minimum the strip's math needs; `ItemGrid` publishes it as the CSS variable the
    // stylesheet's `minmax(...)` reads.
    expect(grid.style.getPropertyValue('--ui-item-grid-min')).toBe('200px');
    // No fixed count: the page never passes `columns`, so the kit is the only writer of the count.
    expect(grid.getAttribute('data-cols')).toBe('6');
  });

  it('fits six columns at 1440 and five at 1280 without a horizontal scroll', async () => {
    for (const [viewport, expected] of [
      [1440, 6],
      [1280, 5],
    ] as const) {
      stubMeasuredWidth(contentWidthAt(viewport));
      const { container, unmount } = renderResults();

      await waitFor(() =>
        expect(gridOf(container).getAttribute('data-cols')).toBe(String(expected)),
      );
      expect(gridOf(container).style.getPropertyValue('--ui-item-grid-cols')).toBe(
        String(expected),
      );
      unmount();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the list layout: one row per series, no adaptive column count', () => {
    const { container } = renderResults({ layout: 'list' });

    const grid = gridOf(container);
    expect(grid.classList.contains('ui-item-grid--list')).toBe(true);
    expect(grid.classList.contains('ui-item-grid--adaptive')).toBe(false);
    expect(grid.getAttribute('data-cols')).toBeNull();
  });

  it('paints a failed read above the grid and retries it', () => {
    const onRetry = vi.fn();
    renderResults({
      error: new ApiError(503, 'service_unavailable', 'AniList indisponível'),
      onRetry,
    });

    expect(screen.getByText('Não foi possível carregar a biblioteca')).toBeTruthy();
    expect(screen.getByText('AniList indisponível')).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
