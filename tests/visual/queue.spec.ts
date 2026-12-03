import { visualContract } from './screen';

/**
 * `/queue` — the live download queue.
 *
 * The rows never arrive on a read: the screen paints only from the `queue` SSE frame, which the
 * stub serves from the recorded snapshot. Pinning the row and its card is what catches the class of
 * regression a jsdom test cannot see — a row whose padding collapsed while its markup stayed
 * identical. There is no CSS grid here on purpose: the list is a flex column, so `grid` is `null`
 * and the row boxes carry the contract.
 */
visualContract({
  name: 'queue',
  route: '/queue',
  anchor: '.queue-page li .ui-card',
  grid: null,
  boxes: {
    page: '.queue-page',
    header: '.queue-page h2',
    list: '.queue-page ul',
    row: '.queue-page li:first-child',
    rowCard: '.queue-page li:first-child > *',
  },
});
