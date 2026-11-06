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
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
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

  it('puts the monitor control on the cover corner, outside the anchor', () => {
    const onToggleMonitored = vi.fn();
    const { container } = renderCard({}, onToggleMonitored);

    const toggle = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    // The kit's coverAction slot is a sibling of the lead, so the control never nests in the link
    // and clicking it cannot navigate.
    expect(toggle.closest('a')).toBeNull();
    expect(toggle.closest('.ui-item-cover-action')).not.toBeNull();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    // The poster shape has no footer switch any more: one field, one control.
    expect(container.querySelector('.ui-item-footer')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();

    fireEvent.click(toggle);
    // The card is presentational: the page owns the PATCH, the card only reports the intent.
    expect(onToggleMonitored).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), false);
    expect(toggle.closest('a')).toBeNull();
  });

  it('reports the monitored state on the cover corner and ships no presentational badge', () => {
    const { container: monitored } = renderCard({ monitored: true });

    const onToggle = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(onToggle.getAttribute('aria-pressed')).toBe('true');
    // The corner glyph is the bookmark the card always drew, filled while monitored.
    const glyph = onToggle.querySelector('svg');
    expect(glyph).not.toBeNull();
    expect(glyph?.getAttribute('fill')).toBe('currentColor');
    // A second, decorative marker next to the button would read as two states.
    expect(monitored.querySelector('.series-card-badge')).toBeNull();

    cleanup();

    renderCard({ monitored: false });
    const offToggle = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(offToggle.getAttribute('aria-pressed')).toBe('false');
    expect(offToggle.querySelector('svg')?.getAttribute('fill')).toBe('none');

    cleanup();

    // The list row has no cover corner to overlay, so it keeps the switch instead.
    const { container: list } = renderCard({}, vi.fn(), 'list');
    expect(list.querySelector('.ui-item-cover-action')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeTruthy();
  });

  it('spells the episode count short on the card line', () => {
    const { container } = renderCard();

    const meta = container.querySelector('.ui-item-meta');
    expect(meta?.textContent).toBe('TV · 2018 · 13 eps');
    expect(meta?.querySelectorAll('.ui-item-meta-sep')).toHaveLength(2);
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

  it('treats any non-list layout as the poster card', () => {
    const { container } = renderCard({}, vi.fn(), 'adaptive');

    const root = container.querySelector('.ui-item');
    // Only grid and list are offered by the screen; anything else keeps the poster shape.
    expect(root?.classList.contains('ui-item--top')).toBe(true);
    expect(root?.classList.contains('ui-item--poster')).toBe(true);

    const toggle = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(toggle.closest('.ui-item-cover-action')).not.toBeNull();
    expect(toggle.closest('a')).toBeNull();
  });
});
