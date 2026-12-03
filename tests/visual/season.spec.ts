import { visualContract } from './screen';

/**
 * `/season` — the desktop Temporada tab (T48 §2).
 *
 * The anchor is a card of the «Lançando hoje» wall, i.e. the grid that exists only after
 * `GET /api/v1/metadata/season` answered **and** the cour entries were filtered to the ones airing
 * on the pinned day. The clock is frozen by the harness, so which four of the twenty recorded
 * entries are "hoje" is a property of the fixture, not of the day the suite runs.
 *
 * The grid is the contract: `ItemGrid` derives its columns from the container, and the wall is the
 * screen's whole body.
 */
visualContract({
  name: 'season',
  route: '/season',
  anchor: '.season-page .ui-item-grid-cell',
  grid: '.season-page .ui-item-grid',
  boxes: {
    page: '.season-page',
    header: '.season-page .ui-page-header',
    title: '.season-page .ui-page-header-title',
    subtitle: '.season-page .ui-page-header-subtitle',
    tabs: '.season-page .ui-tabs',
    wall: '.season-page [role="group"]',
    firstCard: '.season-page .ui-item-grid-cell:first-child > *',
  },
});
