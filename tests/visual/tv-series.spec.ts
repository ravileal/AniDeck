import { visualContract } from './screen';

/**
 * `/tv/series/2` — one series on the television (T37 F5).
 *
 * Two columns: the ficha on the left (title, meta, «próximo», the monitor toggle) and the season's
 * rows on the right, which open centred on the episode the api says the viewer stopped at. The
 * anchor is a row, because the rows only exist once the season answered; the ficha and the toggle
 * are pinned because the screen is a fixed-height layout that a type-scale change moves as a block.
 *
 * The list is scrolled on purpose (the resume episode is centred), so every box below it is
 * measured in that state — the same state a viewer sees when they come back to the series. The
 * harness freezes `scroll-behavior`, so the position is the settled one, never a frame of it.
 */
visualContract({
  name: 'tv-series',
  route: '/tv/series/2',
  anchor: '[data-tv-series] .tv-series-item',
  grid: null,
  boxes: {
    series: '[data-tv-series]',
    info: '.tv-series-info',
    title: '.tv-series-title',
    meta: '.tv-series-meta',
    next: '[data-tv-next]',
    chips: '.tv-series-chips',
    firstChip: '.tv-series-chip:first-child',
    list: '[data-tv-shelf]',
    firstRow: '.tv-series-item-wrap:first-child > *',
    resumedRow: '[data-tv-card][data-focused="true"]',
  },
});
