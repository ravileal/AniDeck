import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ItemGridLayout } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeriesCard } from './SeriesCard';
import type { SeriesDTO } from '../../api/types';

/**
 * T9.4 acceptance for the library card: the cover and the title are one link to the detail screen
 * (so clicking the artwork navigates) and the monitor switch never sits inside that anchor. Both
 * facts now come from the kit's `Item`, whose footer renders as a sibling of the lead link.
 */

const series: SeriesDTO = {
  id: 7,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  coverImage: 'https://cdn.example/file/anime/cover/large/yagate.jpg',
  createdAt: '2026-10-30T03:00:00.000Z',
};

const renderCard = (
  overrides: Partial<SeriesDTO> = {},
  onToggleMonitored: (series: SeriesDTO, monitored: boolean) => void = vi.fn(),
  layout?: ItemGridLayout,
): ReturnType<typeof render> =>
  render(
    <MemoryRouter>
      <SeriesCard
        series={{ ...series, ...overrides }}
        onToggleMonitored={onToggleMonitored}
        layout={layout}
      />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SeriesCard', () => {
  it('links the cover and the title to /series/:id with a single focusable link', () => {
    renderCard();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);

    const link = links[0] as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/series/7');
    // The kit renders the cover and the title inside the same lead anchor.
    expect(link.classList.contains('ui-item-lead')).toBe(true);

    const image = link.querySelector('img');
    expect(image).not.toBeNull();
    expect(image?.getAttribute('src')).toBe(series.coverImage);
    expect(within(link).getByText('Yagate Kimi ni Naru')).toBeTruthy();
  });

  it('puts the initials fallback inside the same link when there is no cover', () => {
    renderCard({ coverImage: null });

    // The kit's Item keeps the meta line inside the lead anchor, so the link name is
    // "title + meta"; match on the title instead of the exact string.
    const link = screen.getByRole('link', { name: /Yagate Kimi ni Naru/ });
    expect(link.querySelector('img')).toBeNull();
    expect(within(link as HTMLElement).getByText('YK')).toBeTruthy();
  });

  it('keeps the monitor switch outside the anchor and still toggles it', () => {
    const onToggleMonitored = vi.fn();
    renderCard({}, onToggleMonitored);

    const toggle = screen.getByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(toggle.closest('a')).toBeNull();
    // The footer is the sibling slot the kit reserves for interactive controls.
    expect(toggle.closest('.ui-item-footer')).not.toBeNull();

    fireEvent.click(toggle);
    // The card is presentational: the page owns the PATCH, the card only reports the intent.
    expect(onToggleMonitored).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), false);
    expect(toggle.closest('a')).toBeNull();
  });

  it('pins a non-interactive monitored badge to the poster cover', () => {
    const { container: monitored } = renderCard({ monitored: true });

    const badge = monitored.querySelector('.series-card-badge');
    expect(badge).not.toBeNull();
    expect(badge?.tagName).toBe('SPAN');
    expect(badge?.getAttribute('data-monitored')).toBe('true');
    // The switch carries the accessible state, so the marker is decoration.
    expect(badge?.getAttribute('aria-hidden')).toBe('true');
    // The kit puts the badge inside the title anchor: it must never hold a control.
    expect(badge?.querySelector('button')).toBeNull();
    expect(badge?.querySelector('a')).toBeNull();
    expect(badge?.querySelector('svg')).not.toBeNull();

    cleanup();

    const { container: unmonitored } = renderCard({ monitored: false });
    const plainBadge = unmonitored.querySelector('.series-card-badge');
    expect(plainBadge).not.toBeNull();
    expect(plainBadge?.getAttribute('data-monitored')).toBe('false');

    cleanup();

    // Only the poster shape has the cover corner to pin the marker to.
    const { container: list } = renderCard({}, vi.fn(), 'list');
    expect(list.querySelector('.series-card-badge')).toBeNull();
  });

  it('renders layout="list" as a horizontal row with the switch in the actions slot', () => {
    const { container } = renderCard({}, vi.fn(), 'list');

    const root = container.querySelector('.ui-item');
    expect(root?.classList.contains('ui-item--start')).toBe(true);
    // A list row has no bordered footer band.
    expect(root?.querySelector('.ui-item-footer')).toBeNull();

    const toggle = screen.getByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(toggle.closest('.ui-item-actions')).not.toBeNull();
    expect(toggle.closest('a')).toBeNull();
  });

  it('renders layout="adaptive" with the cover on top and the switch in the footer', () => {
    const { container } = renderCard({}, vi.fn(), 'adaptive');

    const root = container.querySelector('.ui-item');
    // The adaptive mosaic reflows the column count; the block keeps the grid card shape.
    expect(root?.classList.contains('ui-item--top')).toBe(true);

    const toggle = screen.getByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(toggle.closest('.ui-item-footer')).not.toBeNull();
    expect(toggle.closest('a')).toBeNull();
  });
});
