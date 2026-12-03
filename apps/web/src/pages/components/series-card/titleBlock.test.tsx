import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SeriesDTO } from '../../../api/types';
import { SeriesCardTitle, cardMeta } from './titleBlock';

/**
 * T-H4: the poster's text column is its own module, so the two facts the desktop wall depends on —
 * the reserved two-line title box and the countdown riding the meta line — are pinned here instead
 * of through a mounted card.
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
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const now = Date.parse('2026-11-05T12:00:00.000Z');

afterEach(cleanup);

describe('SeriesCardTitle', () => {
  it('reserves two lines of its own line-height whatever the title needs', () => {
    const { container } = render(<SeriesCardTitle title="Bleach" />);

    const block = container.querySelector<HTMLElement>('.series-card-title');
    expect(block?.textContent).toBe('Bleach');
    // 2 × the pinned 1.3 line-height is the height a one-line title still occupies, so the tag and
    // the meta line that follow start at the same y on every card of the row.
    expect(block?.style.minHeight).toBe('2.6em');
    expect(block?.style.lineHeight).toBe('1.3');
    expect(block?.style.display).toBe('-webkit-box');
    expect(block?.style.overflow).toBe('hidden');
    // Both spellings: the kit ships the prefixed one, the standard one keeps clamping elsewhere.
    expect(block?.style.getPropertyValue('-webkit-line-clamp')).toBe('2');
    expect(block?.style.getPropertyValue('line-clamp')).toBe('2');
  });

  it('sets the title at the wall size — 13.5–14px at weight 700, tighter than the kit default', () => {
    const { container } = render(<SeriesCardTitle title="Bleach" />);

    const block = container.querySelector<HTMLElement>('.series-card-title');
    // The kit's `.ui-item-title` stops at weight 600; six narrower columns ask for the bolder cut
    // so the cover, not the label, stays the card's loudest element at 175px wide.
    expect(block?.style.fontWeight).toBe('700');
    const size = Number.parseFloat(block?.style.fontSize ?? '');
    expect(size).toBeGreaterThanOrEqual(13.5);
    expect(size).toBeLessThanOrEqual(14);
  });
});

describe('cardMeta', () => {
  it('hands the kit a bare string when there is nothing to count down to', () => {
    // A string and not a node: the kit splits it on `·` and draws real dots between the parts.
    expect(cardMeta(series, now)).toBe('TV · 2018 · 13 eps');
  });

  it('adds the countdown beside the same label, on the app accent', () => {
    const nextEpisodeAt = new Date(now + (3 * 24 * 60 + 4 * 60 + 12) * 60_000).toISOString();
    const meta = cardMeta(
      { ...series, airingStatus: 'RELEASING', nextEpisodeNumber: 7, nextEpisodeAt },
      now,
    );

    render(<div>{meta}</div>);

    const countdown = screen.getByText('E07 em 3d 4h');
    expect(countdown.classList.contains('series-card-countdown')).toBe(true);
    // The label stayed the meta line's, not the countdown's.
    expect(screen.getByText('TV · 2018 · 13 eps')).toBeTruthy();
    expect(countdown.getAttribute('title')).toBe(nextEpisodeAt);
    expect(countdown.getAttribute('style')).toContain('color: var(--accent)');
  });
});
