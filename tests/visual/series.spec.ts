import { visualContract } from './screen';

/**
 * `/series/2` — series detail and the episode table.
 *
 * The hero card, the title and the table are the three blocks that rearranged themselves in the
 * regressions that motivated this contract. The table is an HTML table, not a grid, so the row box
 * and the first-row height are the measurements that matter: a type-scale change moves the header
 * row and every row after it, and this is where that shows.
 */
visualContract({
  name: 'series',
  route: '/series/2',
  anchor: '.series-page tbody tr',
  grid: null,
  boxes: {
    page: '.series-page',
    hero: '.series-page .series-card-wrap',
    heroCard: '.series-page .series-card',
    title: '.series-page h2',
    table: '.series-page table',
    firstRow: '.series-page tbody tr:first-child',
  },
});
